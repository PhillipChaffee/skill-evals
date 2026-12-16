import { isObject } from "../scope.js";
import type { EventInput } from "../transcript.js";
import { callsOf, lifecyclePart, numbered, textPart } from "../transcript.js";
import type { End } from "./cursor-end.js";
import {
  count,
  endFrame,
  isEnd,
  judgeEnd,
  nonempty,
  stepNumber,
} from "./cursor-end.js";
import { cursorTool, isCursorToolEvent } from "./cursor-tools.js";
import type { Parsed, TurnState } from "./shared.js";
import { jsonLine, NOT_REPORTED } from "./shared.js";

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
  noTools?: boolean;
};

const START = "tool-call-started";
const COMPLETED = "tool-call-completed";
const TOOL_CALL = "tool_call";
const TEXT_FIELD_COUNT = 4;
const LIFECYCLE_FIELD_COUNT = 3;
const BAD_STREAM = "invalid or incomplete Cursor SDK evidence";
const TOOL_UPDATES = new Set([
  START,
  COMPLETED,
  "partial-tool-call",
  "tool-call-delta",
  "shell-tool-call-delta",
  "shell-output-delta",
]);

/**
 * Checks that reported judge activity stays within a single main model call.
 * @returns A stream check that reports a safe error for a disallowed update.
 */
function judgeUpdateGuard() {
  let completedId: string | undefined;
  return (type: string, delta: Record<string, unknown>): string | undefined => {
    if (
      TOOL_UPDATES.has(type) ||
      (type === "tool-requests-listed" && delta["callCount"] !== 0)
    )
      return "Cursor SDK judge reported tool activity";
    if (type !== "model-call-completed") return undefined;
    const id = delta["modelCallId"];
    if (typeof id !== "string") return BAD_STREAM;
    return id !== (completedId ??= id)
      ? "Cursor SDK judge completed a second model call"
      : undefined;
  };
}

const writeEvent = (emit: Emit, event: EventInput): void => {
  emit({ v: 1, type: "event", event });
};

/**
 * Reports compaction only when the summary and its run both succeeded.
 * @param result - The terminal SDK run, whose result text stays private.
 * @param evidence - The agent ID, summary outcome and safe failure category.
 * @param evidence.agentId - The SDK agent that was compacted.
 * @param evidence.completed - The stream confirmed a non-fallback summary.
 * @param evidence.safeError - A fixed category for a recognized SDK failure.
 * @param emit - The worker's protocol sink.
 */
export function finishCursorCompaction(
  result: unknown,
  evidence: {
    agentId: string;
    completed: boolean;
    safeError: string | undefined;
  },
  emit: Emit,
): void {
  const { agentId, completed, safeError } = evidence;
  const { status, error, usage } = isObject(result) ? result : {};
  const end = endFrame({ status, error, usage }, agentId, null);
  if (end.error !== null || !completed) {
    emit({
      ...end,
      error: safeError ?? "Cursor SDK compaction did not finish successfully",
    });
    return;
  }
  emit({ v: 1, type: "event", event: lifecyclePart("compact") });
  emit(end);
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
  if (part.type === "lifecycle") return state.step === 0;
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
  const { turnIndex, maxSteps, servers = {}, noTools = false } = options;
  const state = evidence();
  const steps = new Map<number, number>();
  const checkJudgeUpdate = noTools ? judgeUpdateGuard() : undefined;
  let text = "";
  let closed = false;

  const fail = (error = BAD_STREAM): void => {
    closed = true;
    emit({ ...endFrame(null, null, null), error });
  };
  const flush = (): void => {
    if (text) writeEvent(emit, textPart(text, { turn: state.step }));
    text = "";
  };
  const onStep = (type: unknown, id: unknown): void => {
    if (!count(id)) fail();
    else if (type === "step-completed") {
      if (!steps.has(id)) fail();
      else if (steps.get(id) === state.step) flush();
    } else if (noTools && state.step > 0) {
      fail("Cursor SDK judge started a second step");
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
      const error = checkJudgeUpdate?.(type, delta);
      if (error) fail(error);
      else if (type === "step-started" || type === "step-completed")
        onStep(type, stepId);
      else if (type === START || type === COMPLETED) {
        flush();
        const part = toolEvent(delta, turnIndex, { state, servers });
        if (part && accept(state, part)) writeEvent(emit, part);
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
      if (end.error && safeError) emit({ ...end, error: safeError });
      else emit(noTools ? judgeEnd(end, state.step) : end);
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
 * Checks an event's step and excludes metadata the worker does not produce.
 * @param value - One serialized event from the worker.
 * @returns Whether the event can be safely handed to `numbered`.
 */
function isPart(value: unknown): value is EventInput {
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
  const lifecycle = () => parts[0]?.type === "lifecycle";
  const invalid = () => ({
    parts: lifecycle() ? [] : parts,
    end: null,
    invalid: true,
  });
  let end: End | null = null;
  for (const line of stdout.split("\n")) {
    if (line === "") continue;
    const frame = readFrame(line);
    if (!frame || end) return invalid();
    if (frame.type === "end") end = frame;
    else if (lifecycle()) return invalid();
    else if (frame.type === "step" && frame.step === state.step + 1)
      state.step = frame.step;
    else if (frame.type === "event" && accept(state, frame.event))
      parts.push(frame.event);
    else return invalid();
  }
  const invalidEnding = lifecycle()
    ? !completedCompaction(end)
    : end?.error === null && state.step === 0;
  return state.open.size > 0 || invalidEnding
    ? invalid()
    : { parts, end, invalid: false };
}

/**
 * Checks the bare terminal evidence that must accompany a compact event.
 * @param end - The ending after the lifecycle event, if present.
 * @returns Whether the compact event can enter the transcript.
 */
const completedCompaction = (end: End | null): boolean =>
  end !== null &&
  end.error === null &&
  !end.hitMaxTurns &&
  nonempty(end.sessionId) &&
  end.finalText === "";

/**
 * Reads a worker's versioned JSONL. A successful prompt needs a step; a missing end needs paired calls.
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
