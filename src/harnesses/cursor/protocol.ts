import path from "node:path";
import { isObject } from "../../scope.js";
import { jsonLine } from "../shared.js";
import type {
  CursorFrame,
  CursorToolCallEvent,
  CursorToolResultEvent,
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

const BAD_STREAM = "invalid or incomplete Cursor SDK evidence";
export const CURSOR_RATE_LIMIT = "Cursor SDK HTTP 429: rate limit reached";

/**
 * Writes the error of a stream that cannot be scored.
 * @param rule - The rule that failed, in fixed words and the names of tools. It never quotes what a tool got or gave.
 * @returns The error.
 */
export const badStream = (rule: string): string => `${BAD_STREAM}: ${rule}`;
/**
 * Reads the rule out of an error of `badStream`.
 * @param error - The error of an end frame.
 * @returns The rule; undefined for another error.
 */
export const brokenRule = (
  error: string | null | undefined,
): string | undefined => error?.split(`${BAD_STREAM}: `)[1];

const PLAIN_NAME = /^[\w.-]{1,64}$/;
/**
 * Names a tool in an error.
 * @param name - The name that the SDK or a frame gives the tool.
 * @returns The name in quotes; no text that is not a plain name, because it could be anything.
 */
export const toolNamed = (name: unknown): string =>
  typeof name === "string" && PLAIN_NAME.test(name)
    ? `tool "${name}"`
    : "an unnamed tool";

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
 * Closes the call that a result answers.
 * @param state - The calls that are still open.
 * @param part - A validated result.
 * @returns The rule that the result breaks; null when it breaks none.
 */
function acceptResult(
  state: Evidence,
  part: CursorToolResultEvent,
): string | null {
  const call = state.open.get(part.callId);
  if (!call) return `a result of ${toolNamed(part.name)} answers no open call`;
  const tool = toolNamed(call.name);
  if (
    (part.kind !== undefined && part.kind !== call.kind) ||
    (part.name !== undefined && part.name !== call.name) ||
    (part.turn !== undefined && part.turn !== call.turn)
  )
    return `a result contradicts the kind, name or step of its call of ${tool}`;
  if (
    part.output === undefined &&
    (call.kind === "mcp" ||
      (!part.isError && (call.kind === "read" || call.kind === "shell")))
  )
    return `a result of ${tool} has no output`;
  state.open.delete(part.callId);
  return null;
}

/**
 * Advances the ledger for one valid event, without letting results invent or move calls.
 * @param state - The latest step and the IDs seen in this worker stream.
 * @param part - A validated private wire event.
 * @returns The rule that the event breaks: contradictory call identities or incomplete evidence. Null when it breaks none.
 */
export function accept(state: Evidence, part: CursorWireEvent): string | null {
  if (part.type === "text")
    return part.turn === state.step ? null : "a text is not of the latest step";
  if (part.type === "lifecycle")
    return state.step === 0 ? null : "a compaction follows a step";
  if (part.type === "tool_result") return acceptResult(state, part);
  const call = `a call of ${toolNamed(part.name)}`;
  if (part.turn !== state.step) return `${call} is not of the latest step`;
  if (state.seen.has(part.callId)) return `${call} repeats an earlier call ID`;
  state.seen.add(part.callId);
  state.open.set(part.callId, part);
  return null;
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
 * @returns The decoded frame, or the rule that a malformed line breaks.
 */
export function readFrame(line: string): CursorFrame | string {
  const frame = jsonLine(line);
  if (!isObject(frame) || frame["v"] !== 1)
    return "a line is not a version 1 JSON frame";
  const { type, event } = frame;
  if (isStep(frame) || isEnd(frame)) return frame;
  if (type !== "event") return "a step, end or unknown frame is malformed";
  if (isPart(event)) return { v: 1, type, event };
  const name = isObject(event) ? event["name"] : undefined;
  return name === undefined
    ? "an event is malformed"
    : `an event of ${toolNamed(name)} is malformed`;
}
