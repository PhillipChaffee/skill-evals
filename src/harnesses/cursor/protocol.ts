import path from "node:path";
import { isObject } from "../../scope.js";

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
const TURN_PREFIX = /^turn \d+: /;

const hasExactKeys = (
  value: Record<string, unknown>,
  keys: readonly string[],
): boolean => {
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => key in value);
};

const integerAtLeast = (value: unknown, min: number): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= min;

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
    integerAtLeast(turnIndex, 0) &&
    (maxSteps === null || integerAtLeast(maxSteps, 1)) &&
    (mcpDir === null || (typeof mcpDir === "string" && path.isAbsolute(mcpDir)))
  );
}
