// How a mock tool answers: the next reply of its queue, and the log that several server processes of one run share. The
// servers of a run and the check of their log after it both use this. It is copied into a run next to `server.ts`, so it
// imports nothing of this package at run time.
import crypto from "node:crypto";
import fs from "node:fs";
import type { McpAnswer, McpResponse, QueuedTool } from "./types.js";

const NO_MATCH = "no response matches";
const PLACEHOLDER = /\{\{([A-Za-z_][A-Za-z0-9_]*)\}\}/g;
const ISO_TIME =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const ADMISSION_KEYS = ["claim", "server", "tool", "input", "at"] as const;
const COMPLETION_KEYS = ["done", "response"] as const;
const READY_KEYS = ["ready", "turn", "tools"] as const;
const ANSWER_KEYS = ["text", "isError"] as const;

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

/**
 * Tells whether a JSON value is an object, and not null or a list.
 * @param value - Anything that JSON can hold.
 * @returns True for an object with keys.
 */
export const isPlainObject = (
  value: unknown,
): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isNonEmpty = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0;

/**
 * Tells whether a value is the zero-based index of a prompt.
 * @param value - Anything that a log line or an option may hold.
 * @returns True for a safe integer from 0.
 */
export const isTurn = (value: unknown): value is number =>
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
export function appendRecord(file: string, record: JournalRecord): void {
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
export function sessionPlayer(): ToolPlayer {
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
export function journalPlayer(server: string, log: string): ToolPlayer {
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
