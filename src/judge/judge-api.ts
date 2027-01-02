import type { Answered } from "../attempts.js";
import type { Usage } from "../run/run-plan.js";
import { joinUrl, send, shown } from "../http.js";
import { messageOf } from "../scope.js";
import { STATUS } from "../status.js";

/** The judge's model on the API path when no `judgeModel` is set. */
export const DEFAULT_API_MODEL = "claude-opus-5-5";

// Statuses that the same request always gets.
const FINAL = new Set<number>([
  STATUS.badRequest,
  STATUS.unauthorized,
  STATUS.paymentRequired,
  STATUS.forbidden,
  STATUS.notFound,
  STATUS.tooLarge,
]);
// The API answers 400 `invalid_request_error` when the organization is out of credit or over its spend limit, as it does
// for a request that is malformed; only the message tells them apart.
const OUT_OF_CREDIT = /credit balance|billing|spend limit|usage limit/i;
const MAX_TOKENS = 16_000;
const PREFLIGHT_TIMEOUT_MS = 10_000;
const TIMED_OUT = /timeout/i;
const ANTHROPIC_VERSION = "2023-06-01";
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

/** A file the judge gets besides the prompt: an image, sent as a block before the text. */
export interface Attachment {
  /** The file's path in the workspace. */
  name: string;
  /** "image/png", "image/jpeg", "image/gif" or "image/webp". */
  mediaType: string;
  /** The file, in base64. */
  data: string;
  /** The hash of the file's bytes, which the cache key holds. */
  sha256: string;
}

/** How to reach the judge model when no harness session is started. */
export interface JudgeApi {
  /** The provider's API shape. One today; another can be added without changing the callers. */
  kind: "anthropic";
  /** The base URL; `/v1/messages` is added. */
  url: string;
  model: string;
  /** The variable the API key is read from. */
  keyVar: string;
  /** How long one request may take. */
  timeoutMs: number;
  /** Ask the server to fall back when the model refuses. Turn off for a proxy that rejects the header. */
  fallbacks: boolean;
  /** Where the key is read from: this process's environment. */
  env: Record<string, string | undefined>;
  /** Why no request may be sent, so that only the judge cache can answer; absent when requests may be sent. */
  cacheOnly?: string;
}

/** What the judge said, or why it said nothing. */
export interface ApiAnswer extends Answered {
  /** The text blocks of the reply, joined; empty when there is an error. */
  text: string;
  usage: Usage;
  /** The model that wrote the reply, as the API names it; absent when it named none. */
  model?: string;
}

/** Token counts as the API states them. */
interface WireTokens {
  input_tokens?: unknown;
  cache_read_input_tokens?: unknown;
  cache_creation_input_tokens?: unknown;
  output_tokens?: unknown;
}

/** The parts of the API's reply that are read. Nothing is trusted to be there. */
interface WireReply {
  model?: unknown;
  content?: { type?: unknown; text?: unknown }[];
  stop_reason?: unknown;
  stop_details?: { category?: unknown };
  /** With a fallback, the top level holds the last model's tokens only, and `iterations` every model's. */
  usage?: WireTokens & { iterations?: unknown };
  error?: { type?: unknown; message?: unknown };
}

const count = (value: unknown): number =>
  typeof value === "number" ? value : 0;

/**
 * Reads the body of an error response.
 * @param raw - The body.
 * @returns The API's own message and error type; the whole body and no type when it is not the API's error shape.
 */
function apiError(raw: string): { message: string; type: string | null } {
  try {
    const { message, type } =
      (Object(JSON.parse(raw)) as WireReply).error ?? {};
    return {
      message: typeof message === "string" ? message : raw,
      type: typeof type === "string" ? type : null,
    };
  } catch {
    return { message: raw, type: null };
  }
}

/**
 * Tells whether an error response means that every other request would be rejected too.
 * @param status - The HTTP status.
 * @param error - The API's message and error type.
 * @param error.message - The API's message.
 * @param error.type - The API's error type. A 403 or a 404 without the API's own type may come from a proxy, and about
 *   this request only.
 * @returns True for a bad key, a key without the permission, no credit, and a model that does not exist.
 */
function rejectsAll(
  status: number,
  error: { message: string; type: string | null },
): boolean {
  return (
    status === STATUS.unauthorized ||
    status === STATUS.paymentRequired ||
    (status === STATUS.forbidden && error.type === "permission_error") ||
    (status === STATUS.notFound && error.type === "not_found_error") ||
    (status === STATUS.badRequest && OUT_OF_CREDIT.test(error.message))
  );
}

/**
 * Writes the request body.
 * @param config - The judge API.
 * @param prompt - The text.
 * @param attachments - Images, put before the text.
 * @returns The JSON of one Messages API request. It sets no `thinking`, `temperature`, `top_p` or `top_k`: current
 *   models reject sampling parameters and keep thinking on by default.
 */
const bodyOf = (
  config: JudgeApi,
  prompt: string,
  attachments: Attachment[],
): string =>
  JSON.stringify({
    model: config.model,
    max_tokens: MAX_TOKENS,
    ...(config.fallbacks ? { fallbacks: "default" } : {}),
    messages: [
      {
        role: "user",
        content: [
          ...attachments.map(({ mediaType, data }) => ({
            type: "image",
            source: { type: "base64", media_type: mediaType, data },
          })),
          { type: "text", text: prompt },
        ],
      },
    ],
  });

/**
 * Adds up the tokens of a reply.
 * @param usage - The reply's usage block.
 * @returns The input tokens, cache reads and writes included, and the output tokens; over every model that ran, when
 *   the server fell back to another one.
 */
function tokensOf(usage: NonNullable<WireReply["usage"]>) {
  const { iterations } = usage;
  const counted: WireTokens[] =
    Array.isArray(iterations) && iterations.length > 0
      ? iterations.map((one) => Object(one) as WireTokens)
      : [usage];
  const sum = (key: keyof WireTokens): number =>
    counted.reduce((total, one) => total + count(one[key]), 0);
  return {
    input:
      sum("input_tokens") +
      sum("cache_read_input_tokens") +
      sum("cache_creation_input_tokens"),
    output: sum("output_tokens"),
  };
}

/**
 * Reads a successful reply.
 * @param raw - The body of a 2xx response.
 * @returns The text, the tokens, the model that wrote it, and the error when the model refused.
 */
function readReply(
  raw: string,
): Omit<ApiAnswer, "usage"> & Pick<Usage, "tokens"> {
  let reply: WireReply;
  try {
    reply = Object(JSON.parse(raw)) as WireReply;
  } catch {
    return { text: "", error: "the reply is not JSON", tokens: null };
  }
  const tokens = tokensOf(reply.usage ?? {});
  const category = reply.stop_details?.category;
  const text = (Array.isArray(reply.content) ? reply.content : [])
    .flatMap((block) =>
      block.type === "text" && typeof block.text === "string"
        ? [block.text]
        : [],
    )
    .join("");
  let error: string | null = null;
  if (reply.stop_reason === "refusal") {
    error = `the model refused to answer${typeof category === "string" ? ` (${category})` : ""}`;
  } else if (reply.stop_reason === "max_tokens") {
    error = "the judge reply was cut at max_tokens";
  } else if (text === "") {
    error = "the judge reply has no text";
  }
  return {
    text: error ? "" : text,
    error,
    tokens,
    ...(typeof reply.model === "string" ? { model: reply.model } : {}),
  };
}

/**
 * Writes the headers of a request to the judge API.
 * @param key - The API key.
 * @returns The key, the API version and the content type.
 */
const headersOf = (key: string): Record<string, string> => ({
  "x-api-key": key,
  "anthropic-version": ANTHROPIC_VERSION,
  "content-type": "application/json",
});

/**
 * Asks the judge model one question, with no harness process.
 * @param config - The API, its key variable and its limits.
 * @param prompt - The text.
 * @param attachments - Images that go before the text.
 * @returns The text and what the call cost: the input tokens are the input, cache reads and cache writes added up, and
 *   the cost is null because the package holds no price table. A failed request, an API error and a refusal come back
 *   as `error`, never as a rejection, with what they say about asking again.
 */
export async function askApi(
  config: JudgeApi,
  prompt: string,
  attachments: Attachment[],
): Promise<ApiAnswer> {
  const started = Date.now();
  const done = (
    text: string,
    error: string | null,
    tokens: Usage["tokens"] = null,
  ): ApiAnswer => ({
    text,
    error,
    usage: { durationMs: Date.now() - started, tokens, costUsd: null },
  });
  if (config.cacheOnly !== undefined) {
    return { ...done("", config.cacheOnly), rejected: true };
  }
  const key = config.env[config.keyVar];
  if (!key) {
    return done("", `the judge API key is not set: set ${config.keyVar}`);
  }
  const endpoint = joinUrl(config.url, "/v1/messages");
  let sent;
  try {
    sent = await send(endpoint, {
      headers: {
        ...headersOf(key),
        ...(config.fallbacks ? { "anthropic-beta": FALLBACK_BETA } : {}),
      },
      body: bodyOf(config, prompt, attachments),
      timeoutMs: config.timeoutMs,
      secret: key,
    });
  } catch (error) {
    return done("", messageOf(error));
  }
  if (!sent.ok) {
    const error = apiError(sent.text);
    return {
      ...done("", `HTTP ${String(sent.status)}: ${shown(error.message, key)}`),
      final: FINAL.has(sent.status),
      rejected: rejectsAll(sent.status, error),
      busy: sent.busy,
    };
  }
  const { text, error, tokens, model } = readReply(sent.text);
  return {
    ...done(text, error, tokens),
    ...(model === undefined ? {} : { model }),
  };
}

/**
 * Asks the API whether the judge can be used, with a request that runs no model and costs nothing.
 * @param config - The judge API, its key and the model.
 * @returns Why every judge request would fail: the API cannot be reached, it rejects the key, or it does not know the
 *   model. Null for any other answer: a proxy may not serve this path.
 */
export async function judgeFault(config: JudgeApi): Promise<string | null> {
  const key = config.env[config.keyVar] ?? "";
  const endpoint = joinUrl(
    config.url,
    `/v1/models/${encodeURIComponent(config.model)}`,
  );
  let sent;
  try {
    sent = await send(endpoint, {
      headers: headersOf(key),
      timeoutMs: PREFLIGHT_TIMEOUT_MS,
      secret: key,
    });
  } catch (error) {
    return TIMED_OUT.test(messageOf(error)) ? null : messageOf(error);
  }
  const { message, type } = apiError(sent.text);
  const said = `HTTP ${String(sent.status)}: ${shown(message, key)}`;
  if (sent.status === STATUS.unauthorized) {
    return `the API rejects the key in ${config.keyVar}: ${said}`;
  }
  return sent.status === STATUS.notFound &&
    type === "not_found_error" &&
    message.includes(config.model)
    ? `the API does not know the model ${config.model}: ${said}`
    : null;
}

/**
 * Builds the function that asks the judge over the API.
 * @param config - The judge API.
 * @returns A function with the shape of a judge session's reply: the final text, the error, and what the call cost.
 */
export const apiAsker =
  (config: JudgeApi) => async (prompt: string, attachments: Attachment[]) => {
    const { text, usage, ...rest } = await askApi(config, prompt, attachments);
    return { finalText: text, ...rest, ...usage };
  };
