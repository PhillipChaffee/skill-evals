// The program of a mock MCP server. It speaks the Model Context Protocol over standard input and output as JSON-RPC 2.0,
// one message per line, and answers `tools/call` from the queued replies of each tool. Staging copies this file and
// `playback.ts` into a run's own directory and starts the copy there, without this package: at run time it imports only
// Node and `playback`. What it loads was checked when the case was loaded, so nothing is checked here.
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { finished } from "node:stream";
import { fileURLToPath } from "node:url";
import type { ToolPlayer } from "./playback.js";
import {
  appendRecord,
  isPlainObject,
  isTurn,
  journalPlayer,
  sessionPlayer,
} from "./playback.js";
import type { McpContract, QueuedTool, ServerSpec } from "./types.js";

/**
 * The protocol versions the server knows, newest first. They are the versions that the MCP client inside Claude Code
 * 2.1.330 lists as its own.
 */
export const PROTOCOL_VERSIONS = [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
  "2024-10-07",
];

const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INVALID_REQUEST = -32600;
const PARSE_ERROR = -32700;
const SERVER_VERSION = "1.0.0";
const USAGE = 2;
const MAX_ARGS = 3;
const FIRST_ARGUMENT = 2;
/** The JSON-RPC protocol version supported by the mock server. */
const RPC_VERSION = "2.0";
/** Environment variable carrying the shared journal path for a staged server. */
export const CALLS_LOG_ENV = "CALLS_LOG";
/** Environment variable carrying the zero-based prompt turn for discovery receipts. */
export const DISCOVERY_TURN_ENV = "DISCOVERY_TURN";

/** Where a server reads from and writes to. */
export interface Streams {
  input: NodeJS.ReadableStream;
  output: NodeJS.WritableStream;
}

type Reply = Record<string, unknown>;

type Request = {
  jsonrpc: unknown;
  id: unknown;
  method: string;
  params: unknown;
};

type ParsedLine =
  | { kind: "empty" }
  | { kind: "reply"; reply: Reply }
  | { kind: "request"; request: Request };

const failure = (id: unknown, code: number, message: string): Reply => ({
  jsonrpc: RPC_VERSION,
  id,
  error: { code, message },
});

/**
 * Checks the request envelope for private discovery evidence without changing the protocol handler's tolerance.
 * @param request - The incoming JSON-RPC envelope, before defaults are applied.
 * @returns True for a version 2.0 request with a usable correlation ID and structured params if supplied.
 */
function canDiscover(request: Request): boolean {
  const { jsonrpc, id, params } = request;
  return (
    jsonrpc === RPC_VERSION &&
    (typeof id === "string" ||
      (typeof id === "number" && Number.isFinite(id))) &&
    (params === undefined || isPlainObject(params) || Array.isArray(params))
  );
}

/**
 * Answers `initialize`.
 * @param spec - The server specification.
 * @param params - The request's params.
 * @returns The negotiated protocol version, tool capability, and server info.
 */
function initialize(spec: ServerSpec, params: unknown) {
  const asked = (params as { protocolVersion?: unknown } | null)
    ?.protocolVersion;
  return {
    protocolVersion:
      PROTOCOL_VERSIONS.find((version) => version === asked) ??
      PROTOCOL_VERSIONS[0],
    capabilities: { tools: {} },
    serverInfo: { name: spec.name, version: SERVER_VERSION },
  };
}

/**
 * Answers `tools/call` for a known tool using the active player.
 * @param spec - The server specification.
 * @param params - The request's params: tool name and optional arguments.
 * @param play - Resolves the known tool call to its answer.
 * @returns The tool result, or null when no tool with that name exists.
 */
function callTool(
  spec: ServerSpec,
  params: unknown,
  play: ToolPlayer,
): Reply | null {
  const { name, arguments: given } = Object(params) as {
    name?: unknown;
    arguments?: unknown;
  };
  const tool =
    typeof name === "string" && Object.hasOwn(spec.tools, name)
      ? spec.tools[name]
      : undefined;
  if (tool === undefined || typeof name !== "string") return null;
  const response = play(name, tool, given ?? {});
  return {
    content: [{ type: "text", text: response.text }],
    ...(response.isError && { isError: true }),
  };
}

/**
 * Answers one JSON-RPC request or ignores a notification.
 * @param spec - The server specification.
 * @param request - The parsed request envelope.
 * @param play - Resolves known `tools/call` requests.
 * @returns The reply to write, or null for an ignored notification.
 */
function answer(
  spec: ServerSpec,
  request: Request,
  play: ToolPlayer,
): Reply | null {
  const { id, method, params } = request;
  const notification = id === undefined;
  const success = (result: Reply): Reply | null =>
    notification ? null : { jsonrpc: RPC_VERSION, id, result };
  if (method === "initialize") return success(initialize(spec, params));
  if (method === "tools/list") {
    const tools = Object.entries(spec.tools).map(([name, tool]) => ({
      name,
      description: tool.description,
      inputSchema: tool.inputSchema,
    }));
    return success({ tools });
  }
  if (notification) return null;
  if (method === "ping") return success({});
  if (method === "tools/call") {
    const result = callTool(spec, params, play);
    return result === null
      ? failure(id, INVALID_PARAMS, "unknown tool")
      : success(result);
  }
  return failure(id, METHOD_NOT_FOUND, `Method not found: ${method}`);
}

/**
 * Decodes one input line into a structured request, an immediate error reply, or empty/ignored input.
 * @param line - One line, which should hold one JSON-RPC message.
 * @returns The decoded envelope or immediate JSON-RPC error reply.
 */
function parseMessage(line: string): ParsedLine {
  if (line.trim() === "") return { kind: "empty" };
  let message: unknown;
  try {
    message = JSON.parse(line);
  } catch {
    return { kind: "reply", reply: failure(null, PARSE_ERROR, "Parse error") };
  }
  const invalid = (id: unknown): ParsedLine => ({
    kind: "reply",
    reply: failure(id, INVALID_REQUEST, "Invalid Request"),
  });
  if (!isPlainObject(message)) return invalid(null);
  const { jsonrpc, id, method, params } = message;
  if (id === null) return invalid(null);
  if (method === undefined) return { kind: "empty" };
  if (typeof method !== "string") return invalid(id ?? null);
  return { kind: "request", request: { jsonrpc, id, method, params } };
}

/**
 * Answers one decoded line.
 * @param spec - The server specification.
 * @param parsed - What `parseMessage` made of the line.
 * @param play - Resolves known `tools/call` requests.
 * @returns The reply to write, or null when there is none.
 */
function replyTo(
  spec: ServerSpec,
  parsed: ParsedLine,
  play: ToolPlayer,
): Reply | null {
  if (parsed.kind === "empty") return null;
  return parsed.kind === "reply"
    ? parsed.reply
    : answer(spec, parsed.request, play);
}

/**
 * Handles one line of input without recording discovery.
 * @param spec - The server specification.
 * @param line - One line, which should hold one JSON-RPC message.
 * @returns The reply to write, or null when there is none.
 */
export const handleLine = (spec: ServerSpec, line: string): Reply | null =>
  replyTo(spec, parseMessage(line), sessionPlayer());

/**
 * Writes a reply and waits for its write callback, even when stdin has closed.
 * @param output - The connection's response stream.
 * @param reply - A JSON-RPC response to serialize as one line.
 * @returns A promise that rejects on write failure or premature output closure.
 */
function writeReply(output: Streams["output"], reply: Reply): Promise<void> {
  const line = `${JSON.stringify(reply)}\n`;
  return new Promise((resolve, reject) => {
    const cleanup = finished(output, { readable: false }, (error) => {
      cleanup();
      reject(error ?? new Error("output ended before reply was written"));
    });
    try {
      output.write(line, (error?: Error | null) => {
        if (error) {
          // Keep the watcher for the error event that follows a failed write callback.
          reject(error);
          return;
        }
        cleanup();
        resolve();
      });
    } catch (error) {
      cleanup();
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

/** Options controlling shared journal playback and discovery receipts for `serve`. */
export interface ServeOptions {
  /** Shared call log path for cross-process playback; absent uses session-local indices. */
  log?: string | undefined;
  /** Prompt index for opt-in discovery receipts in the shared log. */
  discoveryTurn?: number | undefined;
}

/**
 * Advances discovery receipt state for one valid JSON-RPC reply.
 * @param parsed - The decoded line that produced `reply`.
 * @param reply - The reply already written to stdout.
 * @param state - Mutable receipt tracking state for the active connection.
 * @param state.spec - The server specification.
 * @param state.receipt - Target log path and discovery turn, when opted in.
 * @param state.initialized - Whether a valid `initialize` reply was already sent.
 * @param state.recorded - Whether a `ready` receipt was already written.
 */
function trackDiscovery(
  parsed: ParsedLine,
  reply: Reply,
  state: {
    spec: ServerSpec;
    receipt: { log: string; turn: number } | undefined;
    initialized: boolean;
    recorded: boolean;
  },
): void {
  if (
    state.receipt === undefined ||
    state.recorded ||
    parsed.kind !== "request" ||
    !("result" in reply) ||
    !canDiscover(parsed.request)
  )
    return;
  if (parsed.request.method === "initialize") {
    state.initialized = true;
  } else if (parsed.request.method === "tools/list" && state.initialized) {
    appendRecord(state.receipt.log, {
      ready: state.spec.name,
      turn: state.receipt.turn,
      tools: Object.keys(state.spec.tools).sort(),
    });
    state.recorded = true;
  }
}

/**
 * Serves a server until its input ends.
 * @param spec - The server specification.
 * @param streams - Where the JSON-RPC messages come from and go to.
 * @param options - Optional shared journal path and discovery turn index.
 * @returns A promise that settles when the last reply is written, or rejects on stream or journal failure.
 */
export async function serve(
  spec: ServerSpec,
  streams: Streams,
  options: ServeOptions = {},
): Promise<void> {
  const { log, discoveryTurn } = options;
  const play = log ? journalPlayer(spec.name, log) : sessionPlayer();
  const state = {
    spec,
    receipt:
      log && isTurn(discoveryTurn) ? { log, turn: discoveryTurn } : undefined,
    initialized: false,
    recorded: false,
  };
  const lines = readline.createInterface({ input: streams.input });
  try {
    for await (const line of lines) {
      const parsed = parseMessage(line);
      const reply = replyTo(spec, parsed, play);
      if (reply === null) continue;
      await writeReply(streams.output, reply);
      trackDiscovery(parsed, reply, state);
    }
  } finally {
    lines.close();
  }
}

/**
 * Loads a server as staging wrote it.
 * @param name - The server's name.
 * @param dir - Its directory of `<tool>.json` files.
 * @param repliesFile - The file of every server's replies.
 * @returns The server specification.
 */
function load(name: string, dir: string, repliesFile = ""): ServerSpec {
  const read = (file: string): unknown =>
    JSON.parse(fs.readFileSync(file, "utf8"));
  const { mcpResponses } = read(repliesFile) as {
    mcpResponses: Record<string, QueuedTool["sequence"]>;
  };
  const tools = fs
    .readdirSync(dir)
    .sort()
    .map((file) => {
      const tool = path.basename(file, ".json");
      const contract = read(path.join(dir, file)) as McpContract;
      const queued = mcpResponses[`${name}.${tool}`];
      return [tool, { ...contract, sequence: queued ?? [] }] as const;
    });
  return { name, tools: Object.fromEntries(tools) };
}

/** Reads the server that a command line names, with the replies in a file when it names one. */
export type ReadServer = (
  name: string,
  dir: string,
  repliesFile?: string,
) => ServerSpec;

/**
 * Makes the program that serves the server its command line names.
 * @param read - Reads the server.
 * @returns A function that takes `<name> <directory> [case-json]`, the environment, in which `CALLS_LOG` names the
 *   shared log and `DISCOVERY_TURN` opts in with a decimal prompt index, and the streams to serve, by default standard
 *   input and output. It gives the exit code: 0 after input ends, 2 for an invalid argument count.
 */
export const program =
  (read: ReadServer) =>
  async (
    argv: string[],
    env: Record<string, string | undefined>,
    streams: Streams = { input: process.stdin, output: process.stdout },
  ): Promise<number> => {
    const [name, dir, repliesFile] = argv;
    if (name === undefined || dir === undefined || argv.length > MAX_ARGS) {
      process.stderr.write("usage: server <name> <directory> [case-json]\n");
      return USAGE;
    }
    const turn = env[DISCOVERY_TURN_ENV] ?? "";
    await serve(read(name, dir, repliesFile), streams, {
      log: env[CALLS_LOG_ENV],
      discoveryTurn: /^\d+$/.test(turn) ? Number(turn) : undefined,
    });
    return 0;
  };

/**
 * Runs the program with this process's arguments, and ends with exit code 1 and the message when it fails.
 * @param read - Reads the server.
 */
export function start(read: ReadServer): void {
  program(read)(process.argv.slice(FIRST_ARGUMENT), process.env).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      process.stderr.write(
        `${error instanceof Error ? error.message : String(error)}\n`,
      );
      process.exitCode = 1;
    },
  );
}

/**
 * Reports whether this module was launched directly rather than imported.
 * Resolves symlinks on both paths and treats a missing or unresolvable entry path as non-entry.
 * @param entry - Typically `process.argv[1]`.
 * @param url - Typically `import.meta.url`.
 * @returns True when `entry` resolves to the same file as `url`.
 */
function isDirectEntry(entry: string | undefined, url: string): boolean {
  try {
    return (
      entry !== undefined &&
      fs.realpathSync.native(entry) ===
        fs.realpathSync.native(fileURLToPath(url))
    );
  } catch {
    return false;
  }
}

if (isDirectEntry(process.argv[1], import.meta.url)) start(load);
