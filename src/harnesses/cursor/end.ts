import { isObject } from "../../scope.js";
import type { Dispatch, Tokens, ToolKind } from "../shared.js";

export type End = {
  v: 1;
  type: "end";
  sessionId: string | null;
  finalText: string;
  tokens: Tokens | null;
  error: string | null;
  hitMaxTurns: boolean;
};

type CursorLifecycleEvent = {
  role: "system";
  type: "lifecycle";
  name: "compact";
};

type CursorTextEvent = {
  role: "assistant";
  type: "text";
  text: string;
  turn: number;
};

export type CursorToolCallEvent = {
  role: "assistant";
  type: "tool_call";
  callId: string;
  name: string;
  kind: ToolKind;
  input: Record<string, unknown>;
  turn: number;
  dispatch?: Dispatch;
};

export type CursorToolResultEvent = {
  role: "tool";
  type: "tool_result";
  callId: string;
  isError: boolean;
  name?: string;
  kind?: ToolKind;
  turn?: number;
  output?: string;
  durationMs?: number;
};

export type CursorWireEvent =
  | CursorLifecycleEvent
  | CursorTextEvent
  | CursorToolCallEvent
  | CursorToolResultEvent;

export type CursorFrame =
  | { v: 1; type: "step"; step: number }
  | { v: 1; type: "event"; event: CursorWireEvent }
  | End;

export type Emit = (frame: CursorFrame) => void;

/**
 * Narrows counts carried by the worker protocol.
 * @param value - A decoded numeric field.
 * @returns Whether it represents a nonnegative safe integer.
 */
export const count = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
/**
 * Narrows the one-based numbering of model steps.
 * @param value - A decoded step index or step cap.
 * @returns Whether it represents a positive safe integer.
 */
export const stepNumber = (value: unknown): value is number =>
  count(value) && value > 0;
/**
 * Excludes empty identifiers and content from observed evidence.
 * @param value - A decoded field expected to carry text.
 * @returns Whether the field is a string with at least one character.
 */
export const nonempty = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0;

/**
 * Checks whether a stream's ending agrees with its observed activity.
 * @param end - The terminal frame, or null for an interrupted stream.
 * @param compact - Whether the stream showed a compact lifecycle event.
 * @param steps - The number of main steps witnessed before the ending.
 * @returns Whether the ending can be used or left to the runner's stop policy.
 */
export const coherentEnding = (
  end: End | null,
  compact: boolean,
  steps: number,
): boolean =>
  compact
    ? end !== null &&
      end.error === null &&
      !end.hitMaxTurns &&
      nonempty(end.sessionId) &&
      end.finalText === ""
    : end === null || end.error !== null || steps > 0;

const tokensOf = (usage: unknown): Tokens | null =>
  isObject(usage) && count(usage["inputTokens"]) && count(usage["outputTokens"])
    ? { input: usage["inputTokens"], output: usage["outputTokens"] }
    : null;

/**
 * Takes the single usage snapshot produced by `wait()`, and classifies its stop.
 * @param result - The terminal SDK run result, never a streamed usage delta.
 * @param sessionId - The SDK agent ID, not the ID of this run.
 * @param maxSteps - The cap supplied to the SDK; null for an uncapped run.
 * @returns The terminal frame, without raw SDK error details.
 */
export function endFrame(
  result: unknown,
  sessionId: string | null,
  maxSteps: number | null,
): End {
  const run = isObject(result) ? result : {};
  const { status, error, usage } = run;
  const reply = run["result"];
  const hitMaxTurns =
    status === "error" &&
    stepNumber(maxSteps) &&
    isObject(error) &&
    error["code"] === "run_limit_reached";
  const success =
    status === "finished" &&
    error === undefined &&
    (reply === undefined || typeof reply === "string");
  return {
    v: 1,
    type: "end",
    sessionId,
    finalText:
      (success || hitMaxTurns) && typeof reply === "string" ? reply : "",
    tokens: tokensOf(usage),
    error:
      success || hitMaxTurns
        ? null
        : "Cursor SDK run did not finish successfully",
    hitMaxTurns,
  };
}

/**
 * Keeps only a finished judge result backed by one observed step.
 * @param end - The normalized terminal frame from the SDK.
 * @param steps - The number of main steps observed.
 * @returns The usable ending, or an error without a verdict.
 */
export function judgeEnd(end: End, steps: number): End {
  if (end.hitMaxTurns)
    return {
      ...end,
      finalText: "",
      hitMaxTurns: false,
      error: "Cursor SDK judge reached its step limit",
    };
  if (end.error === null && (steps !== 1 || !end.finalText.trim()))
    return {
      ...end,
      finalText: "",
      error: "Cursor SDK judge returned no usable result",
    };
  return end;
}

/**
 * Checks the part of the end frame that can change scoring, in particular the error/limit combination.
 * @param frame - An untrusted JSON object from the private stream.
 * @returns Whether it states a valid ending.
 */
export function isEnd(
  frame: Record<string, unknown>,
): frame is End & Record<string, unknown> {
  const { type, sessionId, finalText, tokens, error, hitMaxTurns } = frame;
  return (
    type === "end" &&
    (sessionId === null || typeof sessionId === "string") &&
    typeof finalText === "string" &&
    (tokens === null ||
      (isObject(tokens) &&
        count(tokens["input"]) &&
        count(tokens["output"]))) &&
    (error === null || nonempty(error)) &&
    typeof hitMaxTurns === "boolean" &&
    !(hitMaxTurns && error !== null)
  );
}
