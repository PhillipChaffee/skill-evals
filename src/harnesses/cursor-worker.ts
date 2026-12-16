import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { isObject } from "../scope.js";
import { cursorServers, hasCursorMcpSettings } from "./cursor-mcp.js";
import { CURSOR_RUNTIME, cursorRuntime } from "./cursor-runtime.js";
import type { Emit } from "./cursor-stream.js";
import { captureCursor } from "./cursor-stream.js";
import { jsonLine } from "./shared.js";

export type CursorRequest = {
  v: 1;
  model: string;
  prompt: string;
  turnIndex: number;
  maxSteps: number | null;
  mcpDir: string | null;
};

type JsonlStore = object;
type AgentOptions = {
  apiKey: string;
  model: { id: string };
  tools: string[];
  mcpServers?: ReturnType<typeof cursorServers>;
  local: {
    cwd: string;
    store: JsonlStore;
    settingSources: ["user"];
    enableAgentRetries: false;
    subagentInherit: Record<string, never>;
  };
};
type Agent = {
  agentId: string;
  send(
    prompt: string,
    options: {
      onDelta: (delta: { update: unknown }) => void;
      limits?: { maxSteps: number };
    },
  ): Promise<{ wait(): Promise<unknown> }>;
  close(): void;
  [Symbol.asyncDispose](): Promise<void>;
};
type CursorSdk = Record<string, unknown> & {
  Agent: { create(options: AgentOptions): Promise<Agent> };
  JsonlLocalAgentStore: new (rootDir: string) => JsonlStore;
};

const INVALID_REQUEST = "invalid Cursor SDK request";
const CONFIGURATION = "Cursor SDK configuration error";
const MCP_CONFLICT = `${CONFIGURATION}: conflicting .cursor/mcp.json`;
const PERMISSION = "Cursor SDK permission denied";
const RATE_LIMIT = "Cursor SDK HTTP 429: rate limit reached";
const FAILED = "Cursor SDK worker failed";
const UNAVAILABLE = `Cursor SDK unavailable: requires ${CURSOR_RUNTIME} and Node >=22.13`;
const TOOLS = ["read", "edit", "delete", "grep", "glob", "ls", "shell", "task"];
const HTTP_ERRORS = new Map(
  Object.entries({
    400: CONFIGURATION,
    401: PERMISSION,
    403: PERMISSION,
    404: CONFIGURATION,
    429: RATE_LIMIT,
  }),
);
const ERRORS_BY_CODE = new Map(
  Object.entries({
    // SDK 1.6.0's convertConnectError prefers these ErrorDetails.Error names;
    // Run.wait() keeps the code but drops the class and HTTP status.
    FREE_USER_RATE_LIMIT_EXCEEDED: RATE_LIMIT,
    PRO_USER_RATE_LIMIT_EXCEEDED: RATE_LIMIT,
    FREE_USER_USAGE_LIMIT: RATE_LIMIT,
    PRO_USER_USAGE_LIMIT: RATE_LIMIT,
    RESOURCE_EXHAUSTED: RATE_LIMIT,
    OPENAI_RATE_LIMIT_EXCEEDED: RATE_LIMIT,
    GENERIC_RATE_LIMIT_EXCEEDED: RATE_LIMIT,
    GPT_4_VISION_PREVIEW_RATE_LIMIT: RATE_LIMIT,
    API_KEY_RATE_LIMIT: RATE_LIMIT,
    RATE_LIMITED: RATE_LIMIT,
    RATE_LIMITED_CHANGEABLE: RATE_LIMIT,
    resource_exhausted: RATE_LIMIT,
    NOT_LOGGED_IN: PERMISSION,
    INVALID_AUTH_ID: PERMISSION,
    NOT_HIGH_ENOUGH_PERMISSIONS: PERMISSION,
    AGENT_REQUIRES_LOGIN: PERMISSION,
    AUTH_TOKEN_NOT_FOUND: PERMISSION,
    AUTH_TOKEN_EXPIRED: PERMISSION,
    UNAUTHORIZED: PERMISSION,
    unauthenticated: PERMISSION,
    permission_denied: PERMISSION,
    BAD_API_KEY: CONFIGURATION,
    BAD_USER_API_KEY: CONFIGURATION,
    BAD_MODEL_NAME: CONFIGURATION,
    MODEL_BLOCKED: CONFIGURATION,
    NOT_FOUND: CONFIGURATION,
    DEPRECATED: CONFIGURATION,
    USER_NOT_FOUND: CONFIGURATION,
    BAD_REQUEST: CONFIGURATION,
    FILE_NOT_FOUND: CONFIGURATION,
    invalid_argument: CONFIGURATION,
    not_found: CONFIGURATION,
    ERR_MODULE_NOT_FOUND: UNAVAILABLE,
  }),
);
const ERROR_CLASSES = Object.entries({
  RateLimitError: RATE_LIMIT,
  AuthenticationError: PERMISSION,
  ConfigurationError: CONFIGURATION,
});

const integerAtLeast = (value: unknown, min: number): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= min;

/**
 * Validates wire data before the worker resolves or loads any SDK code.
 * @param value - The decoded stdin value.
 * @returns Whether the worker can take the fields as a version 1 request.
 */
function isRequest(value: unknown): value is CursorRequest {
  if (!isObject(value)) return false;
  const { v, model, prompt, turnIndex, maxSteps, mcpDir } = value;
  return (
    v === 1 &&
    typeof model === "string" &&
    typeof prompt === "string" &&
    integerAtLeast(turnIndex, 0) &&
    (maxSteps === null || integerAtLeast(maxSteps, 1)) &&
    (mcpDir === null || (typeof mcpDir === "string" && path.isAbsolute(mcpDir)))
  );
}

/**
 * Narrows the pinned SDK at the dynamic import boundary.
 * @param value - The module namespace from the optional peer.
 * @returns The local agent surface the worker calls, if exposed.
 */
function loadedSdk(value: unknown): CursorSdk | undefined {
  if (!isObject(value)) return undefined;
  const { Agent, JsonlLocalAgentStore } = value;
  if (
    (typeof Agent === "function" || isObject(Agent)) &&
    "create" in Agent &&
    typeof Agent["create"] === "function" &&
    typeof JsonlLocalAgentStore === "function"
  )
    return value as CursorSdk;
  return undefined;
}

/**
 * Classifies SDK exceptions and wait errors without reading their messages.
 * @param error - An SDK exception or serialized terminal error.
 * @param sdk - The module with the SDK's own error constructors, if loaded.
 * @returns A fixed protocol error, or undefined for an unrecognized failure.
 */
function category(
  error: unknown,
  sdk: CursorSdk | undefined,
): string | undefined {
  if (!isObject(error)) return undefined;
  const { status, code } = error;
  const http =
    typeof status === "number" ? HTTP_ERRORS.get(String(status)) : undefined;
  const coded = typeof code === "string" ? ERRORS_BY_CODE.get(code) : undefined;
  return (
    http ??
    coded ??
    ERROR_CLASSES.find(([name]) => {
      const constructor = sdk?.[name];
      return typeof constructor === "function" && error instanceof constructor;
    })?.[1]
  );
}

/**
 * Emits a failure without including SDK diagnostics or partially constructed data.
 * @param emit - The worker's protocol sink.
 * @param error - A fixed, safe failure category.
 */
function fail(emit: Emit, error: string): void {
  emit({
    v: 1,
    type: "end",
    error,
    sessionId: null,
    finalText: "",
    tokens: null,
    hitMaxTurns: false,
  });
}

/**
 * Starts the exact local model and keeps session files inside the attempt.
 * @param sdk - The pinned SDK that implements the local agent.
 * @param input - The model ID and the credential removed from the environment.
 * @param input.model - The caller's model ID, without a fallback.
 * @param input.apiKey - The single-use API credential.
 * @param mcpServers - Only this attempt's registered stdio servers, if any.
 * @returns The agent owned by this worker.
 */
function createAgent(
  sdk: CursorSdk,
  input: { model: string; apiKey: string },
  mcpServers: ReturnType<typeof cursorServers>,
): Promise<Agent> {
  const hasMcp = Object.keys(mcpServers).length > 0;
  return sdk.Agent.create({
    apiKey: input.apiKey,
    model: { id: input.model },
    tools: hasMcp ? [...TOOLS, "mcp"] : [...TOOLS],
    ...(hasMcp && { mcpServers }),
    local: {
      cwd: process.cwd(),
      settingSources: ["user"],
      enableAgentRetries: false,
      subagentInherit: {},
      store: new sdk.JsonlLocalAgentStore(path.join(tmpdir(), "sessions")),
    },
  });
}

/**
 * Sends one prompt and closes the agent, even if sending or waiting fails.
 * @param agent - The local SDK agent owned by this worker.
 * @param request - The prompt and configured step limit.
 * @param update - Where the SDK's inner delta goes.
 * @returns The one terminal result, without interpreting transcript fields here.
 */
async function send(
  agent: Agent,
  request: CursorRequest,
  update: (delta: unknown) => void,
): Promise<unknown> {
  const { prompt, maxSteps } = request;
  try {
    const run = await agent.send(prompt, {
      onDelta: (delta) => {
        update(delta.update);
      },
      ...(maxSteps === null ? {} : { limits: { maxSteps } }),
    });
    return await run.wait();
  } finally {
    try {
      // SDK 1.6.0's close() starts releasing the lease without awaiting it.
      await agent[Symbol.asyncDispose]();
    } finally {
      agent.close();
    }
  }
}

/**
 * Validates and executes a wire request with the worker's single-use credential.
 * @param request - The decoded but untrusted request.
 * @param emit - Writes one versioned protocol frame.
 * @param load - Resolves the local SDK after validation and key removal.
 */
export async function runCursor(
  request: unknown,
  emit: Emit,
  load: () => Promise<unknown>,
): Promise<void> {
  const apiKey = process.env["CURSOR_API_KEY"];
  delete process.env["CURSOR_API_KEY"];
  if (!isRequest(request)) {
    fail(emit, INVALID_REQUEST);
    return;
  }
  let sdk: CursorSdk | undefined;
  const terminal = { emitted: false };
  try {
    const tmp = process.env["TMPDIR"];
    if (
      !request.model.trim() ||
      !apiKey?.trim() ||
      !tmp ||
      !path.isAbsolute(tmp) ||
      !fs.statSync(tmp, { throwIfNoEntry: false })?.isDirectory()
    ) {
      fail(emit, CONFIGURATION);
      return;
    }
    if (hasCursorMcpSettings()) {
      fail(emit, MCP_CONFLICT);
      return;
    }
    const { mcpDir, turnIndex, model } = request;
    const mcpServers = mcpDir ? cursorServers(mcpDir, turnIndex) : {};
    sdk = loadedSdk(await load());
    if (!sdk) {
      fail(emit, UNAVAILABLE);
      return;
    }
    const capture = captureCursor(
      { ...request, servers: mcpServers },
      (frame) => {
        if (frame.type === "end") terminal.emitted = true;
        emit(frame);
      },
    );
    const agent = await createAgent(sdk, { model, apiKey }, mcpServers);
    const result = await send(agent, request, capture.update);
    const safeError =
      isObject(result) && result["status"] === "error"
        ? category(result["error"], sdk)
        : undefined;
    capture.finish(result, agent.agentId, safeError);
  } catch (error) {
    if (!terminal.emitted) fail(emit, category(error, sdk) ?? FAILED);
  }
}

/**
 * Tests whether Node launched this file, allowing a symlink to the worker.
 * @returns False for imports, including launches with no script argument.
 */
function isDirectEntry(): boolean {
  try {
    const entry = process.argv[1];
    return (
      entry !== undefined &&
      fs.realpathSync(entry) === fs.realpathSync(fileURLToPath(import.meta.url))
    );
  } catch {
    return false;
  }
}

/**
 * Reads a single stdin request and connects the process's private wire.
 */
async function main(): Promise<void> {
  const write = process.stdout.write.bind(process.stdout);
  const emit: Emit = (frame) => {
    write(`${JSON.stringify(frame)}\n`);
  };
  // Only the protocol writer uses stdout. SDK logging may include private data.
  const sink = new Writable({
    write: (_chunk, _encoding, done) => {
      done();
    },
  });
  process.stdout.write = sink.write.bind(sink);
  process.stderr.write = sink.write.bind(sink);
  try {
    await runCursor(
      jsonLine(fs.readFileSync(0, "utf8").trim()),
      emit,
      async () => {
        const runtime = cursorRuntime();
        return runtime ? ((await import(runtime.url)) as unknown) : null;
      },
    );
  } catch {
    fail(emit, FAILED);
  }
}

if (isDirectEntry()) void main();
