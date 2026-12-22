import fs from "node:fs";
import path from "node:path";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { isObject } from "../../scope.js";
import { jsonLine } from "../shared.js";
import type { CursorSdk, LocalAgent } from "./local.js";
import { loadedSdk, openLocalAgent, usingAgent } from "./local.js";
import { cursorServers, hasCursorMcpSettings } from "./mcp.js";
import type { CursorRequest } from "./protocol.js";
import { CURSOR_RATE_LIMIT, isRequest } from "./protocol.js";
import { CURSOR_UNAVAILABLE, cursorRuntime } from "./runtime.js";
import type { Emit } from "./stream.js";
import { captureCursor, finishCursorCompaction } from "./stream.js";

export type { CursorRequest } from "./protocol.js";

const INVALID_REQUEST = "invalid Cursor SDK request";
const CONFIGURATION = "Cursor SDK configuration error";
const MODEL_UNAVAILABLE =
  "Cursor SDK model unavailable: choose an available model with --model or --judge-model";
const MCP_CONFLICT = `${CONFIGURATION}: conflicting .cursor/mcp.json`;
const BAD_SESSION = `${CONFIGURATION}: expected a local session id`;
const NO_CHECKPOINT = `${CONFIGURATION}: no local session checkpoint`;
const WRONG_SESSION = `${CONFIGURATION}: unexpected local session id`;
const PERMISSION = "Cursor SDK permission denied";
const RATE_LIMIT = CURSOR_RATE_LIMIT;
const FAILED = "Cursor SDK worker failed";
const UNAVAILABLE = CURSOR_UNAVAILABLE;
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
    BAD_MODEL_NAME: MODEL_UNAVAILABLE,
    MODEL_BLOCKED: MODEL_UNAVAILABLE,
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
  const coded = typeof code === "string" ? ERRORS_BY_CODE.get(code) : undefined;
  if (coded === MODEL_UNAVAILABLE) return coded;
  const http =
    typeof status === "number" ? HTTP_ERRORS.get(String(status)) : undefined;
  return (
    http ??
    coded ??
    ERROR_CLASSES.find(([name]) => {
      const constructor = sdk?.errorClasses.get(name);
      return constructor !== undefined && error instanceof constructor;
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
 * Finds the terminal outcome of exactly one compaction, without using its body.
 * @param agent - The resumed local agent.
 * @returns The last streamed summary status and the result of waiting for the run.
 */
async function summarize(agent: LocalAgent) {
  const run = await agent.summarize();
  let completed = false;
  for await (const message of run.stream()) {
    if (isObject(message) && message["type"] === "summary")
      completed =
        message["status"] === "completed" &&
        (message["fallback"] === undefined || message["fallback"] === false);
  }
  return { completed, result: await run.wait() };
}

/**
 * Classifies an SDK terminal result object's error field when status is `"error"`.
 * @param result - The settled value from `run.wait()`.
 * @param sdk - The loaded SDK module.
 * @returns Safe protocol error string, or undefined.
 */
const safeTerminalError = (
  result: unknown,
  sdk: CursorSdk,
): string | undefined =>
  isObject(result) && result["status"] === "error"
    ? category(result["error"], sdk)
    : undefined;

/**
 * Runs one compaction turn against an existing resumed local agent.
 * @param sdk - The loaded SDK module.
 * @param agent - The resumed agent owned by this worker.
 * @param input - The requested session ID and protocol sink.
 * @param input.sessionId - The requested local session ID that must match `agent.agentId`.
 * @param input.emit - The worker's protocol sink.
 */
async function executeCompact(
  sdk: CursorSdk,
  agent: LocalAgent,
  input: { sessionId: string; emit: Emit },
): Promise<void> {
  const { sessionId, emit } = input;
  const outcome = await usingAgent(agent, async () =>
    agent.agentId === sessionId ? summarize(agent) : null,
  );
  if (outcome === null) {
    fail(emit, WRONG_SESSION);
    return;
  }
  finishCursorCompaction(
    outcome.result,
    {
      agentId: agent.agentId,
      completed: outcome.completed,
      safeError: safeTerminalError(outcome.result, sdk),
    },
    emit,
  );
}

/**
 * Runs a turn in its existing local agent, or creates one for a fresh prompt or judge vote.
 * @param sdk - The pinned SDK exposing the local store and agent.
 * @param input - The worker request and its process-local configuration.
 * @param input.request - The prompt, judge, or compaction request.
 * @param input.apiKey - The credential removed from the environment.
 * @param input.tmp - The attempt's private temp directory.
 * @param emit - The worker's protocol sink.
 */
async function execute(
  sdk: CursorSdk,
  input: { request: CursorRequest; apiKey: string; tmp: string },
  emit: Emit,
): Promise<void> {
  const { request } = input;
  const servers =
    request.mode === "prompt" && request.mcpDir
      ? cursorServers(request.mcpDir, request.turnIndex)
      : {};
  const agent = await openLocalAgent(sdk, input, servers);
  if (agent === null) {
    fail(emit, NO_CHECKPOINT);
    return;
  }
  if (request.mode === "compact") {
    await executeCompact(sdk, agent, { sessionId: request.sessionId, emit });
    return;
  }
  const noTools = request.mode === "judge";
  const maxSteps = noTools ? 1 : request.maxSteps;
  const turnIndex = noTools ? 0 : request.turnIndex;
  const expectedSession = noTools ? null : request.sessionId;
  const capture = captureCursor(
    { turnIndex, maxSteps, servers, noTools },
    emit,
  );
  const outcome = await usingAgent(agent, async () => {
    if (expectedSession !== null && agent.agentId !== expectedSession)
      return null;
    const run = await agent.send(request.prompt, {
      onDelta: ({ update }) => {
        capture.update(update);
      },
      ...(maxSteps === null ? {} : { limits: { maxSteps } }),
    });
    return { result: await run.wait() };
  });
  if (outcome === null) {
    fail(emit, WRONG_SESSION);
    return;
  }
  capture.finish(
    outcome.result,
    agent.agentId,
    safeTerminalError(outcome.result, sdk),
  );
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
    const sessionId = request.mode === "judge" ? null : request.sessionId;
    // The pinned SDK routes bc- IDs to its cloud API even with local options.
    if (
      sessionId === null
        ? request.mode === "compact"
        : !sessionId.trim() || sessionId.startsWith("bc-")
    ) {
      fail(emit, BAD_SESSION);
      return;
    }
    // Project settings enable their MCP config independently of the tool allowlist.
    if (hasCursorMcpSettings()) {
      fail(emit, MCP_CONFLICT);
      return;
    }
    sdk = loadedSdk(await load());
    if (!sdk) {
      fail(emit, UNAVAILABLE);
      return;
    }
    await execute(sdk, { request, apiKey, tmp }, (frame) => {
      if (frame.type === "end") terminal.emitted = true;
      emit(frame);
    });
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
      fs.realpathSync.native(entry) ===
        fs.realpathSync.native(fileURLToPath(import.meta.url))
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
