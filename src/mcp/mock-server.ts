#!/usr/bin/env node
/* eslint-disable max-lines -- Standalone stdio server staged as one file with no runtime package imports, so protocol, ordered playback, journal framing, and shared contract/reply validators must coexist here. */
// The mock MCP server: `skill-evals-mcp-mock <server> <directory> [case-json]`. It speaks the Model Context Protocol
// over standard input and output as JSON-RPC 2.0, one message per line, and answers `tools/call` from schema-only
// `<tool>.json` files joined with `mcpResponses` in call order. This file imports nothing of this package at run time,
// so that Node can run it as it is, from the sources and from the compiled package alike.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { finished } from "node:stream";
import { fileURLToPath } from "node:url";
import type {
  McpAnswer,
  McpContract,
  McpResponse,
  QueuedTool,
} from "./types.js";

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
const INVALID = "Invalid Request";
const NO_MATCH = "no response matches";
/** The JSON-RPC protocol version supported by the mock server. */
const RPC_VERSION = "2.0";
/** Environment variable carrying the shared journal path for a staged server. */
export const CALLS_LOG_ENV = "CALLS_LOG";
/** Environment variable carrying the zero-based prompt turn for discovery receipts. */
export const DISCOVERY_TURN_ENV = "DISCOVERY_TURN";
const JSON_EXT = ".json";
/** Portable MCP name syntax; server names also reserve the `__` separator. */
export const MCP_NAME = /^[a-z][a-z0-9_-]*$/;

/**
 * Checks whether a name can identify one server in both a case and the harness.
 * @param name - The basename selected by a case or passed to the executable.
 * @returns True when the name follows MCP syntax and does not contain `__`.
 */
export const isServerName = (name: string): boolean =>
  MCP_NAME.test(name) && !name.includes("__");
const PLACEHOLDER = /\{\{([A-Za-z_][A-Za-z0-9_]*)\}\}/g;
const ISO_TIME =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const CONTRACT_KEYS = ["description", "inputSchema"] as const;
const RESPONSE_KEYS = ["when", "text", "isError"] as const;
const ADMISSION_KEYS = ["claim", "server", "tool", "input", "at"] as const;
const COMPLETION_KEYS = ["done", "response"] as const;
const READY_KEYS = ["ready", "turn", "tools"] as const;
const ANSWER_KEYS = ["text", "isError"] as const;

/** What a server exposes: its name and its queued tools by name. */
export interface ServerSpec {
  name: string;
  tools: Readonly<Record<string, QueuedTool>>;
}

/** Where a server reads from and writes to. */
export interface Streams {
  input: NodeJS.ReadableStream;
  output: NodeJS.WritableStream;
}

/** One call admission appended to `CALLS_LOG` before selecting a reply. */
export interface AdmissionRecord {
  claim: string;
  server: string;
  tool: string;
  input: unknown;
  at: string;
}

/** One call completion appended to `CALLS_LOG` after selecting a reply. */
export interface CompletionRecord {
  done: string;
  response: McpAnswer;
}

/** One connection that initialized and listed the server's tools during a prompt. */
export type ReadyRecord = { ready: string; turn: number; tools: string[] };

/** Private record shapes written to `CALLS_LOG`. */
export type JournalRecord = AdmissionRecord | CompletionRecord | ReadyRecord;

/** Resolves one known tool call into its answer for the active session or attempt. */
export type ToolPlayer = (
  toolName: string,
  tool: QueuedTool,
  input: unknown,
) => McpAnswer;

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

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isNonEmpty = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0;

const isTurn = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

const isIsoTime = (value: unknown): value is string =>
  typeof value === "string" &&
  ISO_TIME.test(value) &&
  Number.isFinite(Date.parse(value));

const hasExactKeys = (
  value: Record<string, unknown>,
  keys: readonly string[],
): boolean =>
  Object.keys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key));

/**
 * Checks that an object contains only keys from `allowed`.
 * @param value - Parsed object to check.
 * @param allowed - Allowed own keys.
 * @param where - Diagnostic location prefix.
 * @throws {Error} When an unknown key is present.
 */
function requireAllowedKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  where: string,
): void {
  const unknown = Object.keys(value).find((key) => !allowed.includes(key));
  if (unknown !== undefined) {
    throw new Error(
      `${where}: unknown key "${unknown}"; allowed: ${allowed.join(", ")}`,
    );
  }
}

/**
 * Normalizes a JSON call input to the argument map `nextReply` reads.
 * @param value - Raw arguments supplied on `tools/call` or stored in a claim record.
 * @returns The object itself when plain, else an empty map.
 */
export function normalizeArgs(value: unknown): Record<string, unknown> {
  return isPlainObject(value) ? value : {};
}

/**
 * Writes an argument's value as the text a placeholder or a pattern sees.
 * @param value - An argument of a call.
 * @returns A string as it is; a number or boolean as `String` gives it; anything else as JSON.
 */
function argumentText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return JSON.stringify(value);
}

/**
 * Tells whether a response's `when` fits the arguments of a call.
 * @param when - Argument name to a regular expression; absent fits every call.
 * @param args - The call's arguments.
 * @returns True when every named argument is present and its text matches its expression.
 */
function fits(
  when: Readonly<Record<string, string>> | undefined,
  args: Record<string, unknown>,
): boolean {
  return Object.entries(when ?? {}).every(([name, pattern]) => {
    const value = args[name];
    return (
      Object.hasOwn(args, name) &&
      value !== undefined &&
      new RegExp(pattern).exec(argumentText(value)) !== null
    );
  });
}

/**
 * Fills the `{{argument}}` placeholders of a text.
 * @param text - A response's text.
 * @param args - The call's arguments.
 * @returns The filled text, or the names of the placeholders whose argument the call did not give.
 */
function fill(
  text: string,
  args: Record<string, unknown>,
): { text: string } | { missing: string[] } {
  const missing: string[] = [];
  const filled = text.replace(PLACEHOLDER, (_all, name: string) => {
    if (Object.hasOwn(args, name) && args[name] !== undefined) {
      return argumentText(args[name]);
    }
    missing.push(name);
    return "";
  });
  return missing.length > 0 ? { missing } : { text: filled };
}

/**
 * Advances one tool's ordered queue by inspecting only its head entry.
 * @param sequence - The tool's scripted replies in call order.
 * @param index - The current head index into `sequence`.
 * @param args - The normalized call arguments.
 * @returns The answer and next index; only a matched head advances `index`.
 */
export function nextReply(
  sequence: readonly McpResponse[],
  index: number,
  args: Record<string, unknown>,
): { answer: McpAnswer; next: number } {
  const head = sequence[index];
  if (head === undefined || !fits(head.when, args)) {
    return { answer: { text: NO_MATCH, isError: true }, next: index };
  }
  const next = index + 1;
  const filled = fill(head.text, args);
  if ("missing" in filled) {
    return {
      answer: {
        text: `missing argument ${filled.missing.map((name) => `"${name}"`).join(", ")}`,
        isError: true,
      },
      next,
    };
  }
  return {
    answer: { text: filled.text, isError: head.isError ?? false },
    next,
  };
}

/**
 * Parses an admission record when the object matches its exact schema.
 * @param value - Parsed JSON object from one journal line.
 * @returns The typed admission record, or null when the shape does not match.
 */
function parseAdmission(
  value: Record<string, unknown>,
): AdmissionRecord | null {
  if (!hasExactKeys(value, ADMISSION_KEYS)) return null;
  const { claim, server, tool, input, at } = value;
  if (
    !isNonEmpty(claim) ||
    !isNonEmpty(server) ||
    !isNonEmpty(tool) ||
    !isIsoTime(at)
  ) {
    return null;
  }
  return { claim, server, tool, input, at };
}

/**
 * Parses a completion record when the object matches its exact schema.
 * @param value - Parsed JSON object from one journal line.
 * @returns The typed completion record, or null when the shape does not match.
 */
function parseCompletion(
  value: Record<string, unknown>,
): CompletionRecord | null {
  if (!hasExactKeys(value, COMPLETION_KEYS)) return null;
  const { done, response } = value;
  if (
    !isNonEmpty(done) ||
    !isPlainObject(response) ||
    !hasExactKeys(response, ANSWER_KEYS)
  ) {
    return null;
  }
  const { text, isError } = response;
  if (typeof text !== "string" || typeof isError !== "boolean") return null;
  return { done, response: { text, isError } };
}

/**
 * Parses a discovery receipt without assuming which server or turn to expect.
 * @param value - Parsed JSON object from one journal line.
 * @returns The receipt, or null when the row does not match the schema.
 */
function parseReady(value: Record<string, unknown>): ReadyRecord | null {
  if (!hasExactKeys(value, READY_KEYS)) return null;
  const { ready, turn, tools } = value;
  if (!isNonEmpty(ready) || !isTurn(turn) || !Array.isArray(tools)) return null;
  if (!tools.every(isNonEmpty)) return null;
  return { ready, turn, tools };
}

/**
 * Validates and parses one line of the live call journal.
 * @param line - One raw line without its trailing newline.
 * @returns The parsed private record, or a reason string when damaged.
 */
export function parseJournalLine(line: string): JournalRecord | string {
  if (line === "") return "empty line";
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return "invalid JSON";
  }
  if (!isPlainObject(parsed)) return "record must be an object";
  return (
    parseAdmission(parsed) ??
    parseCompletion(parsed) ??
    parseReady(parsed) ??
    "unexpected record shape"
  );
}

/**
 * Appends one newline-terminated JSON record in a single checked `O_APPEND` write.
 * @param file - The shared attempt call log path.
 * @param record - The private record to serialize.
 * @throws {Error} When the write is short or the file cannot be opened.
 */
function appendRecord(file: string, record: JournalRecord): void {
  const data = Buffer.from(`${JSON.stringify(record)}\n`, "utf8");
  const flags =
    fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT;
  const fd = fs.openSync(file, flags);
  try {
    const written = fs.writeSync(fd, data, 0, data.length);
    if (written !== data.length) {
      throw new Error(
        `short write to call log: wrote ${String(written)} of ${String(data.length)} bytes`,
      );
    }
  } finally {
    fs.closeSync(fd);
  }
}

interface PrefixState {
  claims: Set<string>;
  done: Set<string>;
  index: number;
}

interface ClaimTarget {
  server: string;
  tool: string;
  claim: string;
  sequence: readonly McpResponse[];
}

/**
 * Applies one journal line while folding admissions up to the caller's claim.
 * @param record - Validated record from the journal prefix.
 * @param target - The caller's server, tool, claim id, and sequence.
 * @param state - Running claim sets and tool head index across the prefix.
 * @returns The caller's answer once `target.claim` is folded, else null.
 * @throws {Error} When the prefix holds a duplicate claim or an invalid completion.
 */
function stepPrefix(
  record: JournalRecord,
  target: ClaimTarget,
  state: PrefixState,
): McpAnswer | null {
  if ("ready" in record) return null;
  if ("done" in record) {
    if (!state.claims.has(record.done) || state.done.has(record.done)) {
      throw new Error(`unexpected completion "${record.done}" in call log`);
    }
    state.done.add(record.done);
    return null;
  }
  if (state.claims.has(record.claim)) {
    throw new Error(`duplicate claim "${record.claim}" in call log`);
  }
  state.claims.add(record.claim);
  if (record.server !== target.server || record.tool !== target.tool) {
    return null;
  }
  const step = nextReply(
    target.sequence,
    state.index,
    normalizeArgs(record.input),
  );
  state.index = step.next;
  return record.claim === target.claim ? step.answer : null;
}

/**
 * Replays framed admissions of one tool in file order up through the caller's claim.
 * @param log - The attempt's call log file.
 * @param target - The caller's server, tool, claim id, and sequence.
 * @returns The deterministic answer for `target.claim`.
 * @throws {Error} When a line before the claim is damaged or the claim is absent.
 */
function replayToClaim(log: string, target: ClaimTarget): McpAnswer {
  const framed = fs.readFileSync(log, "utf8").split("\n").slice(0, -1);
  const state: PrefixState = {
    claims: new Set<string>(),
    done: new Set<string>(),
    index: 0,
  };
  for (const [at, line] of framed.entries()) {
    const parsed = parseJournalLine(line);
    if (typeof parsed === "string") {
      throw new Error(`corrupt call log at line ${String(at + 1)}: ${parsed}`);
    }
    const chosen = stepPrefix(parsed, target, state);
    if (chosen !== null) return chosen;
  }
  throw new Error(`missing claim "${target.claim}" in call log`);
}

/**
 * Creates an in-memory player for standalone sessions without `CALLS_LOG`.
 * @returns A player tracking one queue index per tool within the session.
 */
function sessionPlayer(): ToolPlayer {
  const indices = new Map<string, number>();
  return (toolName, tool, input) => {
    const step = nextReply(
      tool.sequence,
      indices.get(toolName) ?? 0,
      normalizeArgs(input),
    );
    indices.set(toolName, step.next);
    return step.answer;
  };
}

/**
 * Creates a cross-process journal player backed by `CALLS_LOG`.
 * @param server - The server name stamped on each admission.
 * @param log - The attempt's shared call log file.
 * @returns A player that admits, replays to its claim, and records completion.
 */
function journalPlayer(server: string, log: string): ToolPlayer {
  return (toolName, tool, input) => {
    const claim = crypto.randomUUID();
    const at = new Date().toISOString();
    appendRecord(log, { claim, server, tool: toolName, input, at });
    const answer = replayToClaim(log, {
      server,
      tool: toolName,
      claim,
      sequence: tool.sequence,
    });
    appendRecord(log, { done: claim, response: answer });
    return answer;
  };
}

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
  const known = PROTOCOL_VERSIONS.find((version) => version === asked);
  return {
    protocolVersion: known ?? PROTOCOL_VERSIONS[0],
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
  if (!isPlainObject(message))
    return { kind: "reply", reply: failure(null, INVALID_REQUEST, INVALID) };
  const { jsonrpc, id, method, params } = message;
  if (id === null)
    return { kind: "reply", reply: failure(null, INVALID_REQUEST, INVALID) };
  if (method === undefined) return { kind: "empty" };
  if (typeof method !== "string") {
    return {
      kind: "reply",
      reply: failure(id ?? null, INVALID_REQUEST, INVALID),
    };
  }
  return { kind: "request", request: { jsonrpc, id, method, params } };
}

/**
 * Handles one line of input without recording discovery.
 * @param spec - The server specification.
 * @param line - One line, which should hold one JSON-RPC message.
 * @param play - Resolves known `tools/call` requests; defaults to an isolated single-call player.
 * @returns The reply to write, or null when there is none.
 */
export function handleLine(
  spec: ServerSpec,
  line: string,
  play: ToolPlayer = sessionPlayer(),
): Reply | null {
  const parsed = parseMessage(line);
  if (parsed.kind === "empty") return null;
  return parsed.kind === "reply"
    ? parsed.reply
    : answer(spec, parsed.request, play);
}

/**
 * Parses and validates a response's `when` map.
 * @param value - Raw `when` property from a reply entry.
 * @param where - Location label for error messages.
 * @returns Validated argument regex map.
 * @throws {Error} When `when` is not an object of valid regular-expression strings.
 */
function parseWhen(value: unknown, where: string): Record<string, string> {
  if (!isPlainObject(value)) {
    throw new Error(
      `${where}: "when" must be an object of argument names to regular expressions`,
    );
  }
  return Object.fromEntries(
    Object.entries(value).map(([arg, pattern]) => {
      if (typeof pattern !== "string") {
        throw new Error(
          `${where}: when.${arg} must be a regular expression, as a string`,
        );
      }
      try {
        new RegExp(pattern);
      } catch (error) {
        throw new Error(
          `${where}: when.${arg} is not a regular expression: ${(error as Error).message}`,
          { cause: error },
        );
      }
      return [arg, pattern];
    }),
  );
}

/**
 * Parses and validates one reply entry from `mcpResponses`.
 * @param value - Raw array element from a tool's reply sequence.
 * @param where - Location label for error messages.
 * @returns Validated response object.
 * @throws {Error} When keys, types, or `when` patterns are invalid.
 */
export function parseResponse(value: unknown, where: string): McpResponse {
  if (!isPlainObject(value)) {
    throw new Error(`${where}: a response must be an object`);
  }
  requireAllowedKeys(value, RESPONSE_KEYS, where);
  const { when, text, isError } = value;
  if (typeof text !== "string") {
    throw new Error(`${where}: "text" must be a string`);
  }
  if (isError !== undefined && typeof isError !== "boolean") {
    throw new Error(`${where}: "isError" must be true or false`);
  }
  return {
    ...(when !== undefined && { when: parseWhen(when, where) }),
    text,
    ...(isError !== undefined && { isError }),
  };
}

/**
 * Parses and validates one schema-only `<tool>.json` contract text.
 * @param text - Raw UTF-8 text of the tool definition file.
 * @param where - Location label naming the file for diagnostics.
 * @param qualified - Qualified `<server>.<tool>` key for embedded-response migration errors.
 * @returns The validated contract with `description` and `inputSchema`.
 * @throws {Error} When the text is not JSON, embeds `responses`, or has invalid fields.
 */
function parseContract(
  text: string,
  where: string,
  qualified: string,
): McpContract {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`${where}: ${(error as Error).message}`, { cause: error });
  }
  if (!isPlainObject(parsed)) throw new Error(`${where}: must be an object`);
  if (Object.hasOwn(parsed, "responses")) {
    throw new Error(
      `${where}: tool files are schema-only; move "responses" to mcpResponses["${qualified}"]`,
    );
  }
  requireAllowedKeys(parsed, CONTRACT_KEYS, where);
  const { description, inputSchema } = parsed;
  if (typeof description !== "string") {
    throw new Error(`${where}: "description" must be a string`);
  }
  if (!isPlainObject(inputSchema)) {
    throw new Error(`${where}: "inputSchema" must be an object`);
  }
  return { description, inputSchema };
}

/**
 * Reads every schema-only `<tool>.json` contract from one server directory.
 * @param dir - Real path to the server directory.
 * @param info - Diagnostic label and server name for error messages.
 * @param info.where - Case/path prefix shown in diagnostics.
 * @param info.server - Server name used in `mcpResponses["<server>.<tool>"]` hints.
 * @returns Map of sorted tool names to validated contracts.
 * @throws {Error} When the directory is empty, holds non-file/symlink entries, invalid names, or invalid contracts.
 */
export function readContracts(
  dir: string,
  info: { where: string; server: string },
): Record<string, McpContract> {
  const entries = fs
    .readdirSync(dir, { withFileTypes: true })
    .sort((left, right) => (left.name < right.name ? -1 : 1));
  if (entries.length === 0) {
    throw new Error(`${info.where}: holds no tool files`);
  }
  const contracts: Record<string, McpContract> = {};
  for (const entry of entries) {
    const tool = entry.name.endsWith(JSON_EXT)
      ? entry.name.slice(0, -JSON_EXT.length)
      : "";
    if (!entry.isFile() || !MCP_NAME.test(tool)) {
      throw new Error(
        `${info.where}/${entry.name}: only regular files named <tool>.json are allowed, with a tool name that matches ${String(MCP_NAME)}; links are not followed`,
      );
    }
    const file = path.join(dir, entry.name);
    contracts[tool] = parseContract(
      fs.readFileSync(file, "utf8"),
      `${info.where}/${entry.name}`,
      `${info.server}.${tool}`,
    );
  }
  return contracts;
}

/**
 * Reads the scripted reply queues for one server from a case or replies JSON file.
 * @param server - The server name whose `<server>.<tool>` entries are selected.
 * @param contracts - The server's known tool contracts, by tool name.
 * @param file - Path to a `case.json` or staged `replies.json` file.
 * @returns Map of tool name to validated reply sequence.
 * @throws {Error} When `mcpResponses` or any entry for this server is invalid.
 */
function readReplies(
  server: string,
  contracts: Readonly<Record<string, McpContract>>,
  file: string,
): Map<string, McpResponse[]> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`${file}: ${(error as Error).message}`, { cause: error });
  }
  if (!isPlainObject(parsed)) {
    throw new Error(`${file}: replies file must be an object`);
  }
  const raw = Object.hasOwn(parsed, "mcpResponses")
    ? parsed["mcpResponses"]
    : undefined;
  const queues = new Map<string, McpResponse[]>();
  if (raw === undefined) return queues;
  if (!isPlainObject(raw)) {
    throw new Error(`${file}: "mcpResponses" must be an object`);
  }
  const prefix = `${server}.`;
  for (const [key, list] of Object.entries(raw)) {
    if (!key.startsWith(prefix)) continue;
    const tool = key.slice(prefix.length);
    if (!Object.hasOwn(contracts, tool)) {
      throw new Error(
        `${file}: mcpResponses["${key}"] names no tool of "${server}"`,
      );
    }
    if (!Array.isArray(list)) {
      throw new Error(`${file}: mcpResponses["${key}"] must be a list`);
    }
    queues.set(
      tool,
      list.map((entry: unknown, index) =>
        parseResponse(
          entry,
          `${file}: mcpResponses["${key}"][${String(index)}]`,
        ),
      ),
    );
  }
  return queues;
}

/**
 * Reads a server's schema-only tool files and optional case or staged replies JSON.
 * @param name - The server's name, which the call log and `serverInfo` carry.
 * @param dir - Directory holding schema-only `<tool>.json` files.
 * @param repliesFile - Optional `case.json` or staged `replies.json` holding `mcpResponses`.
 * @returns The server specification with every tool paired with its ordered reply queue.
 * @throws {Error} When a tool or replies file cannot be read, is not JSON, or has an invalid shape.
 */
export function readServer(
  name: string,
  dir: string,
  repliesFile?: string,
): ServerSpec {
  if (!isServerName(name)) {
    throw new Error(
      `Invalid server name "${name}"; must match ${String(MCP_NAME)} without "__"`,
    );
  }
  const contracts = readContracts(dir, { where: dir, server: name });
  const queues =
    repliesFile === undefined
      ? new Map<string, McpResponse[]>()
      : readReplies(name, contracts, repliesFile);
  const tools: Record<string, QueuedTool> = Object.fromEntries(
    Object.entries(contracts).map(([tool, contract]): [string, QueuedTool] => [
      tool,
      { ...contract, sequence: queues.get(tool) ?? [] },
    ]),
  );
  return { name, tools };
}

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
      if (parsed.kind === "empty") continue;
      const reply =
        parsed.kind === "reply"
          ? parsed.reply
          : answer(spec, parsed.request, play);
      if (reply === null) continue;
      await writeReply(streams.output, reply);
      trackDiscovery(parsed, reply, state);
    }
  } finally {
    lines.close();
  }
}

/**
 * Starts the server the command line names.
 * @param argv - `<name> <directory> [case-json]`.
 * @param env - `CALLS_LOG` names the shared log and `DISCOVERY_TURN` opts in with a decimal prompt index.
 * @param streams - Where the messages come from and go to. Default: standard input and output.
 * @returns The exit code: 0 after input ends, 2 for an invalid argument count.
 */
export async function main(
  argv: string[],
  env: Record<string, string | undefined>,
  streams: Streams = { input: process.stdin, output: process.stdout },
): Promise<number> {
  const [name, dir, repliesFile] = argv;
  if (name === undefined || dir === undefined || argv.length > MAX_ARGS) {
    process.stderr.write("usage: server <name> <directory> [case-json]\n");
    return USAGE;
  }
  const turn = env[DISCOVERY_TURN_ENV] ?? "";
  await serve(readServer(name, dir, repliesFile), streams, {
    log: env[CALLS_LOG_ENV],
    discoveryTurn: /^\d+$/.test(turn) ? Number(turn) : undefined,
  });
  return 0;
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

if (isDirectEntry(process.argv[1], import.meta.url)) {
  void main(process.argv.slice(FIRST_ARGUMENT), process.env).then(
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
