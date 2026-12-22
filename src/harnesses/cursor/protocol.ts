import path from "node:path";
import { isObject } from "../../scope.js";
import { jsonLine } from "../shared.js";
import type {
  CursorFrame,
  CursorToolCallEvent,
  CursorWireEvent,
} from "./end.js";
import { count, isEnd, nonempty, stepNumber } from "./end.js";
import { isCursorToolEvent } from "./tools.js";

export type {
  CursorFrame,
  CursorToolCallEvent,
  CursorWireEvent,
  Emit,
} from "./end.js";

export type PromptRequest = {
  v: 1;
  mode: "prompt";
  model: string;
  prompt: string;
  turnIndex: number;
  maxSteps: number | null;
  mcpDir: string | null;
  sessionId: string | null;
  projectRules: boolean;
};

export type JudgeRequest = {
  v: 1;
  mode: "judge";
  model: string;
  prompt: string;
};

export type CompactRequest = {
  v: 1;
  mode: "compact";
  model: string;
  sessionId: string;
};

export type CursorRequest = PromptRequest | JudgeRequest | CompactRequest;

export const BAD_STREAM = "invalid or incomplete Cursor SDK evidence";
export const CURSOR_RATE_LIMIT = "Cursor SDK HTTP 429: rate limit reached";

const PROMPT_KEYS = [
  "v",
  "mode",
  "model",
  "prompt",
  "turnIndex",
  "maxSteps",
  "mcpDir",
  "sessionId",
  "projectRules",
];
const JUDGE_KEYS = ["v", "mode", "model", "prompt"];
const COMPACT_KEYS = ["v", "mode", "model", "sessionId"];
const TEXT_FIELD_COUNT = 4;
const LIFECYCLE_FIELD_COUNT = 3;
const TURN_PREFIX = /^turn \d+: /;

const hasExactKeys = (
  value: Record<string, unknown>,
  keys: readonly string[],
): boolean => {
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => key in value);
};

/**
 * Matches Cursor's own rate-limit error text, including the multi-turn `"turn N: "` prefix.
 * @param error - The run or turn error string.
 * @returns True only when the error is Cursor's rate-limit diagnostic.
 */
export const isCursorRateLimit = (error: string): boolean =>
  error === CURSOR_RATE_LIMIT ||
  (TURN_PREFIX.test(error) &&
    error.replace(TURN_PREFIX, "") === CURSOR_RATE_LIMIT);

/**
 * Validates wire data before the worker resolves or loads any SDK code.
 * @param value - The decoded stdin value.
 * @returns Whether the worker can take the fields as a version 1 request.
 */
export function isRequest(value: unknown): value is CursorRequest {
  if (
    !isObject(value) ||
    value["v"] !== 1 ||
    typeof value["model"] !== "string"
  )
    return false;
  if (value["mode"] === "judge") {
    return (
      hasExactKeys(value, JUDGE_KEYS) && typeof value["prompt"] === "string"
    );
  }
  if (value["mode"] === "compact") {
    return (
      hasExactKeys(value, COMPACT_KEYS) &&
      typeof value["sessionId"] === "string"
    );
  }
  if (value["mode"] !== "prompt" || !hasExactKeys(value, PROMPT_KEYS))
    return false;
  const { prompt, turnIndex, maxSteps, mcpDir, sessionId, projectRules } =
    value;
  return (
    typeof prompt === "string" &&
    typeof projectRules === "boolean" &&
    (sessionId === null || typeof sessionId === "string") &&
    count(turnIndex) &&
    (maxSteps === null || stepNumber(maxSteps)) &&
    (mcpDir === null || (typeof mcpDir === "string" && path.isAbsolute(mcpDir)))
  );
}

/**
 * Creates an empty step and call-pairing ledger shared by worker capture and runner parsing.
 * @returns Fresh mutable ledger state.
 */
export const evidence = () => ({
  step: 0,
  open: new Map<string, CursorToolCallEvent>(),
  seen: new Set<string>(),
});
export type Evidence = ReturnType<typeof evidence>;

/**
 * Advances the ledger for one valid event, without letting results invent or move calls.
 * @param state - The latest step and the IDs seen in this worker stream.
 * @param part - A validated private wire event.
 * @returns False for contradictory call identities or incomplete evidence.
 */
export function accept(state: Evidence, part: CursorWireEvent): boolean {
  if (part.type === "text") return part.turn === state.step;
  if (part.type === "lifecycle") return state.step === 0;
  if (!nonempty(part.callId)) return false;
  if (part.type === "tool_call") {
    if (part.turn !== state.step || state.seen.has(part.callId)) return false;
    state.seen.add(part.callId);
    state.open.set(part.callId, part);
    return true;
  }
  const call = state.open.get(part.callId);
  if (
    !call ||
    (part.kind !== undefined && part.kind !== call.kind) ||
    (part.name !== undefined && part.name !== call.name) ||
    (part.turn !== undefined && part.turn !== call.turn)
  )
    return false;
  if (
    part.output === undefined &&
    (call.kind === "mcp" ||
      (!part.isError && (call.kind === "read" || call.kind === "shell")))
  )
    return false;
  state.open.delete(part.callId);
  return true;
}

/**
 * Narrows a version 1 step frame.
 * @param frame - An untrusted decoded JSON value.
 * @returns True when `frame` is a valid step frame.
 */
export const isStep = (
  frame: unknown,
): frame is Extract<CursorFrame, { type: "step" }> =>
  isObject(frame) &&
  frame["v"] === 1 &&
  frame["type"] === "step" &&
  stepNumber(frame["step"]);

/**
 * Checks an event's step and excludes metadata the worker does not produce.
 * @param value - One serialized event from the worker.
 * @returns Whether the event is a closed `CursorWireEvent`.
 */
function isPart(value: unknown): value is CursorWireEvent {
  if (!isObject(value)) return false;
  const { type, role, turn, text } = value;
  if (type === "lifecycle") {
    return (
      role === "system" &&
      value["name"] === "compact" &&
      Object.keys(value).length === LIFECYCLE_FIELD_COUNT
    );
  }
  if (type === "text") {
    return (
      role === "assistant" &&
      stepNumber(turn) &&
      nonempty(text) &&
      Object.keys(value).length === TEXT_FIELD_COUNT
    );
  }
  return (turn === undefined || stepNumber(turn)) && isCursorToolEvent(value);
}

/**
 * Validates a whole line before it can enter the evidence ledger.
 * @param line - One nonempty line from protocol stdout.
 * @returns The decoded frame, or null for a malformed line.
 */
export function readFrame(line: string): CursorFrame | null {
  const frame = jsonLine(line);
  if (!isObject(frame) || frame["v"] !== 1) return null;
  const { type, event } = frame;
  if (isStep(frame) || isEnd(frame)) return frame;
  return type === "event" && isPart(event) ? { v: 1, type, event } : null;
}
