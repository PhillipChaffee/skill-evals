import { isObject } from "../scope.js";
import type { EventInput } from "../transcript.js";
import { callsOf, numbered, textPart } from "../transcript.js";
import { cursorTool, isCursorToolEvent } from "./cursor-tools.js";
import type { Parsed, Tokens, TurnState } from "./shared.js";
import { jsonLine, NOT_REPORTED } from "./shared.js";

type End = {
  v: 1;
  type: "end";
  sessionId: string | null;
  finalText: string;
  tokens: Tokens | null;
  error: string | null;
  hitMaxTurns: boolean;
};

export type CursorFrame =
  | { v: 1; type: "step"; step: number }
  | { v: 1; type: "event"; event: EventInput }
  | End;

export type Emit = (frame: CursorFrame) => void;
export type Capture = {
  update: (delta: unknown) => void;
  finish(result: unknown, agentId: string, safeError?: string): void;
};
type CaptureOptions = {
  turnIndex: number;
  maxSteps: number | null;
  servers?: Readonly<Record<string, unknown>>;
};

const START = "tool-call-started";
const COMPLETED = "tool-call-completed";
const TOOL_CALL = "tool_call";
const TEXT_FIELD_COUNT = 4;
const BAD_STREAM = "invalid or incomplete Cursor SDK evidence";

const count = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const stepNumber = (value: unknown): value is number =>
  count(value) && value > 0;
const nonempty = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0;
const nullableString = (value: unknown): value is string | null =>
  value === null || typeof value === "string";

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
function endFrame(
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

const evidence = () => ({
  step: 0,
  open: new Map<string, EventInput>(),
  seen: new Set<string>(),
});
type Evidence = ReturnType<typeof evidence>;

/**
 * Advances the ledger for one valid event, without letting results invent or move calls.
 * @param state - The latest step and the IDs seen in this worker stream.
 * @param part - An event whose fields have passed shape validation.
 * @returns False for contradictory call identities or incomplete evidence.
 */
function accept(state: Evidence, part: EventInput): boolean {
  if (part.type === "text") return part.turn === state.step;
  const { callId, kind, name, turn } = part;
  if (!nonempty(callId)) return false;
  if (part.type === TOOL_CALL) {
    if (turn !== state.step || state.seen.has(callId)) return false;
    state.seen.add(callId);
    state.open.set(callId, part);
    return true;
  }
  const call = state.open.get(callId);
  if (
    !call ||
    (kind !== undefined && kind !== call.kind) ||
    (name !== undefined && name !== call.name) ||
    (turn !== undefined && turn !== call.turn)
  )
    return false;
  if (
    part.output === undefined &&
    (call.kind === "mcp" ||
      (!part.isError && (call.kind === "read" || call.kind === "shell")))
  )
    return false;
  state.open.delete(callId);
  return true;
}

/**
 * Checks the path the SDK repeats before the completion arguments are discarded.
 * @param call - The open read.
 * @param delta - The completion with its original SDK payload.
 * @returns Whether the completion names the same literal path.
 */
function matchesReadPath(
  call: EventInput,
  delta: Record<string, unknown>,
): boolean {
  const tool = delta["toolCall"];
  const args = isObject(tool) ? tool["args"] : undefined;
  return (
    isObject(call.input) &&
    isObject(args) &&
    args["path"] === call.input["path"]
  );
}

/**
 * Narrows an SDK tool delta and keeps any raw decoding errors inside the worker.
 * @param delta - An SDK committed update, whether valid or malformed.
 * @param turnIndex - The user turn that namespaces the tool identity.
 * @param context - The requesting step ledger and permitted MCP servers.
 * @param context.state - The ledger that remembers the requesting step.
 * @param context.servers - The staged servers provided to the local SDK.
 * @returns The translated event, or null when it cannot supply evidence.
 */
function toolEvent(
  delta: Record<string, unknown>,
  turnIndex: number,
  context: { state: Evidence; servers: Readonly<Record<string, unknown>> },
): EventInput | null {
  const { state, servers } = context;
  const id = delta["callId"];
  if (!nonempty(id)) return null;
  const callId = `${String(turnIndex)}:${id}`;
  const started = delta["type"] === START;
  const call = started ? undefined : state.open.get(callId);
  const turn = started ? state.step : call?.turn;
  if (!stepNumber(turn)) return null;
  if (call?.name === "read" && !matchesReadPath(call, delta)) return null;
  try {
    return cursorTool(delta, callId, { call, servers, turn });
  } catch {
    return null;
  }
}

/**
 * Captures the main loop in arrival order, sharing tool identities across start and completion.
 * @param options - The user turn, step cap and permitted MCP providers.
 * @param emit - Writes one private frame synchronously.
 * @returns Call `update` with `onDelta`'s inner update and `finish` with the result of `wait()`.
 */
export function captureCursor(options: CaptureOptions, emit: Emit): Capture {
  const { turnIndex, maxSteps, servers = {} } = options;
  const state = evidence();
  const steps = new Map<number, number>();
  let text = "";
  let closed = false;

  const fail = (): void => {
    closed = true;
    emit({ ...endFrame(null, null, null), error: BAD_STREAM });
  };
  const writeEvent = (event: EventInput): void => {
    emit({ v: 1, type: "event", event });
  };
  const flush = (): void => {
    if (text) writeEvent(textPart(text, { turn: state.step }));
    text = "";
  };
  const onStep = (type: unknown, id: unknown): void => {
    if (!count(id)) fail();
    else if (type === "step-completed") {
      if (!steps.has(id)) fail();
      else if (steps.get(id) === state.step) flush();
    } else if (!steps.has(id)) {
      flush();
      steps.set(id, ++state.step);
      emit({ v: 1, type: "step", step: state.step });
    }
  };
  return {
    update(delta) {
      if (closed) return;
      if (!isObject(delta) || typeof delta["type"] !== "string") {
        fail();
        return;
      }
      const { type, stepId, text: fragment } = delta;
      if (type === "step-started" || type === "step-completed")
        onStep(type, stepId);
      else if (type === START || type === COMPLETED) {
        flush();
        const part = toolEvent(delta, turnIndex, { state, servers });
        if (part && accept(state, part)) writeEvent(part);
        else fail();
      } else if (type === "text-delta") {
        if (typeof fragment !== "string" || state.step === 0) fail();
        else text += fragment;
      }
    },
    finish(result, agentId, safeError) {
      if (closed) return;
      flush();
      closed = true;
      const end = endFrame(result, agentId, maxSteps);
      emit(end.error && safeError ? { ...end, error: safeError } : end);
    },
  };
}

const isStep = (
  frame: unknown,
): frame is Extract<CursorFrame, { type: "step" }> =>
  isObject(frame) &&
  frame["v"] === 1 &&
  frame["type"] === "step" &&
  stepNumber(frame["step"]);

/**
 * Checks the part of the end frame that can change scoring, in particular the error/limit combination.
 * @param frame - An untrusted JSON object from the private stream.
 * @returns Whether it states a valid ending.
 */
function isEnd(
  frame: Record<string, unknown>,
): frame is End & Record<string, unknown> {
  const { type, sessionId, finalText, tokens, error, hitMaxTurns } = frame;
  return (
    type === "end" &&
    nullableString(sessionId) &&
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

/**
 * Checks an event's step and excludes metadata the worker does not produce.
 * @param value - One serialized event from the worker.
 * @returns Whether the event can be safely handed to `numbered`.
 */
function isPart(value: unknown): value is EventInput {
  if (!isObject(value)) return false;
  const { type, role, turn, text } = value;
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
function readFrame(line: string): CursorFrame | null {
  const frame = jsonLine(line);
  if (!isObject(frame) || frame["v"] !== 1) return null;
  const { type, event } = frame;
  if (isStep(frame) || isEnd(frame)) return frame;
  return type === "event" && isPart(event) ? { v: 1, type, event } : null;
}

/**
 * Reads the stream until the first contradiction. A complete prefix remains available for diagnostics.
 * @param stdout - The worker's protocol output.
 * @returns The valid prefix and the ending, only when consistent with the prefix.
 */
function readStream(stdout: string) {
  const state = evidence();
  const parts: EventInput[] = [];
  let end: End | null = null;
  for (const line of stdout.split("\n")) {
    if (line === "") continue;
    const frame = readFrame(line);
    if (!frame || end) return { parts, end: null, invalid: true };
    if (frame.type === "end") end = frame;
    else if (frame.type === "step" && frame.step === state.step + 1)
      state.step = frame.step;
    else if (frame.type === "event" && accept(state, frame.event))
      parts.push(frame.event);
    else return { parts, end: null, invalid: true };
  }
  return state.open.size > 0
    ? { parts, end: null, invalid: true }
    : { parts, end, invalid: false };
}

/**
 * Reads a worker's versioned JSONL. A missing end is excusable only if all observed calls are paired.
 * @param stdout - Protocol stdout, including a possible last line without a newline.
 * @returns The ordered transcript and terminal values, or a non-scoreable protocol error.
 */
export function parseCursor(stdout: string): Parsed {
  const { parts, end, invalid } = readStream(stdout);
  const transcript = numbered(parts);
  return {
    finalText: end?.finalText ?? "",
    transcript,
    toolCalls: callsOf(transcript),
    sessionId: end?.sessionId ?? null,
    tokens: end?.tokens ?? null,
    costUsd: null,
    loaded: NOT_REPORTED,
    error: invalid ? BAD_STREAM : end ? end.error : "no Cursor SDK end frame",
    hitMaxTurns: end?.hitMaxTurns ?? false,
    unfinished: !invalid && !end,
  };
}

/**
 * Counts main-thread steps immediately; events and duplicate frames do not count.
 * @param line - The decoded JSON value supplied by the runner's turn watch.
 * @param state - The watch's running total and set of already seen step numbers.
 */
export function countCursorTurns(line: unknown, state: TurnState): void {
  if (!isStep(line)) return;
  const id = String(line.step);
  if (state.seen.has(id)) return;
  state.seen.add(id);
  state.turns += 1;
}
