import type { Busy } from "./attempts.js";
import { busyOf } from "./attempts.js";
import { messageOf } from "./scope.js";

const SHOWN_LENGTH = 200;
const REDACTED = "[redacted]";

/**
 * Hides a secret in text that came from a provider, which may echo what it was sent.
 * @param text - Any text of a response or an error.
 * @param secret - The API key; empty hides nothing.
 * @returns The text with every occurrence of the secret replaced by `[redacted]`.
 */
const redact = (text: string, secret: string): string =>
  secret === "" ? text : text.split(secret).join(REDACTED);

/**
 * Shortens provider text for a reason that is written to `results.json`.
 * @param text - A message or a body.
 * @param secret - The API key, hidden before the text is cut, so that no half of it is left at the cut.
 * @returns The trimmed text, redacted and cut to 200 characters.
 */
export const shown = (text: string, secret: string): string =>
  redact(text.trim(), secret).slice(0, SHOWN_LENGTH);

/**
 * Joins a base URL and a path.
 * @param base - The base URL, with or without trailing slashes.
 * @param path - The path, which starts with a slash.
 * @returns The endpoint.
 */
export const joinUrl = (base: string, path: string): string =>
  `${base.replace(/\/+$/, "")}${path}`;

/**
 * Writes a base URL for the results, which people share.
 * @param url - A URL that parses.
 * @returns The URL without a user name, a password, a query or a fragment, any of which may hold a secret.
 */
export function publicUrl(url: string): string {
  const { origin, pathname } = new URL(url);
  return joinUrl(origin + pathname, "");
}

/** What one request needs. */
interface Request {
  headers: Record<string, string>;
  /** The body of a POST; absent for a GET. */
  body?: string;
  /** The request ends after this long. */
  timeoutMs: number;
  /** The API key, which an error message never carries. */
  secret: string;
}

/** What came back. */
interface Sent {
  /** Whether the status is 2xx. */
  ok: boolean;
  status: number;
  text: string;
  /** Set when the same request may succeed after a wait. */
  busy: Busy | null;
}

/**
 * Says why a request got no response.
 * @param error - What `fetch` threw; its own message is only "fetch failed", and the cause names the fault.
 * @returns The message, with the cause's when there is one.
 */
function whyFailed(error: unknown): string {
  const { cause } = Object(error) as { cause?: unknown };
  const code = (Object(cause) as { code?: unknown }).code;
  const detail =
    cause === undefined
      ? ""
      : messageOf(cause) || (typeof code === "string" ? code : "");
  return detail === "" ? messageOf(error) : `${messageOf(error)}: ${detail}`;
}

/**
 * Sends one request with a time limit: a POST when it has a body, else a GET.
 * @param endpoint - The URL.
 * @param request - Headers, body, limit and the secret to hide.
 * @returns The status, the body text, and whether to ask again after a wait.
 * @throws {Error} When the request fails or times out; the message names the endpoint and hides the secret. The error
 *   has no cause: the original would hold the text that echoed the secret.
 */
export async function send(endpoint: string, request: Request): Promise<Sent> {
  const sent = await fetch(endpoint, {
    method: request.body === undefined ? "GET" : "POST",
    headers: request.headers,
    ...(request.body === undefined ? {} : { body: request.body }),
    signal: AbortSignal.timeout(request.timeoutMs),
  })
    .then(async (response) => ({
      ok: response.ok,
      status: response.status,
      text: await response.text(),
      busy: response.ok ? null : busyOf(response.status, response.headers),
    }))
    .catch(whyFailed);
  if (typeof sent === "string") {
    throw new Error(
      redact(`the request to ${endpoint} failed: ${sent}`, request.secret),
    );
  }
  return sent;
}
