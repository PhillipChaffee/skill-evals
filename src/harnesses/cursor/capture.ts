import { isObject } from "../../scope.js";
import { canonical } from "../../tree-hash.js";
import { count, endFrame, judgeEnd, nonempty, stepNumber } from "./end.js";
import type {
  CursorToolCallEvent,
  CursorWireEvent,
  Emit,
  Evidence,
} from "./protocol.js";
import { accept, badStream, evidence, toolNamed } from "./protocol.js";
import { CursorToolError, cursorTool } from "./tools.js";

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
const TOOL_UPDATES = new Set([
  START,
  COMPLETED,
  "partial-tool-call",
  "tool-call-delta",
  "shell-tool-call-delta",
  "shell-output-delta",
]);
const REQUIRED_MATCH_KEYS: Record<string, readonly string[]> = {
  read: ["path"],
  edit: ["path"],
  delete: ["path"],
  shell: ["command"],
};
const OPTIONAL_MATCH_KEYS: Record<string, readonly string[]> = {
  glob: ["globPattern", "targetDirectory", "pattern", "path"],
  grep: ["pattern", "path"],
  ls: ["path"],
  task: ["description", "prompt", "model", "subagentType"],
};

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
    if (typeof id !== "string") return badStream("a model call has no ID");
    return id !== (completedId ??= id)
      ? "Cursor SDK judge completed a second model call"
      : undefined;
  };
}

const writeEvent = (emit: Emit, event: CursorWireEvent): void => {
  emit({ v: 1, type: "event", event });
};

/**
 * Reports compaction only when the summary and its run both succeeded.
 * @param result - The terminal SDK run, whose result text stays private.
 * @param summary - The agent ID, summary outcome and safe failure category.
 * @param summary.agentId - The SDK agent that was compacted.
 * @param summary.completed - The stream confirmed a non-fallback summary.
 * @param summary.safeError - A fixed category for a recognized SDK failure.
 * @param emit - The worker's protocol sink.
 */
export function finishCursorCompaction(
  result: unknown,
  summary: {
    agentId: string;
    completed: boolean;
    safeError: string | undefined;
  },
  emit: Emit,
): void {
  const { agentId, completed, safeError } = summary;
  const { status, error, usage } = isObject(result) ? result : {};
  const end = endFrame({ status, error, usage }, agentId, null);
  if (end.error !== null || !completed) {
    emit({
      ...end,
      error: safeError ?? "Cursor SDK compaction did not finish successfully",
    });
    return;
  }
  writeEvent(emit, { role: "system", type: "lifecycle", name: "compact" });
  emit(end);
}

/**
 * Verifies identifying native tool arguments repeated on completion before they are discarded.
 * @param call - The open tool call recorded on start.
 * @param delta - The completion delta carrying the SDK's raw `toolCall.args`.
 * @returns False when a repeated identifying argument contradicts the start call.
 */
function matchesCompletionArgs(
  call: CursorToolCallEvent,
  delta: Record<string, unknown>,
): boolean {
  const tool = delta["toolCall"];
  const args = isObject(tool) ? tool["args"] : undefined;
  if (!isObject(args)) return false;
  const required = REQUIRED_MATCH_KEYS[call.name];
  if (required !== undefined) {
    return required.every(
      (key) => nonempty(call.input[key]) && args[key] === call.input[key],
    );
  }
  const optional = OPTIONAL_MATCH_KEYS[call.name];
  if (optional !== undefined) {
    return optional.every((key) => {
      const startVal = call.input[key];
      const endVal = args[key];
      if (startVal === undefined && endVal === undefined) return true;
      if (startVal === undefined || endVal === undefined) return false;
      return canonical(endVal) === canonical(startVal);
    });
  }
  return true;
}

/**
 * Narrows an SDK tool delta, enters it in the ledger and keeps any raw decoding errors inside the worker.
 * @param delta - An SDK committed update, whether valid or malformed.
 * @param turnIndex - The user turn that namespaces the tool identity.
 * @param context - The requesting step ledger and permitted MCP servers.
 * @param context.state - The ledger that remembers the requesting step.
 * @param context.servers - The staged servers provided to the local SDK.
 * @returns The translated event, or the rule that the update breaks when it cannot supply evidence.
 */
function toolEvent(
  delta: Record<string, unknown>,
  turnIndex: number,
  context: { state: Evidence; servers: Readonly<Record<string, unknown>> },
): CursorWireEvent | string {
  const { state, servers } = context;
  const { callId: id, toolCall } = delta;
  const native = isObject(toolCall) ? toolCall["type"] : undefined;
  if (!nonempty(id)) return `an update of ${toolNamed(native)} has no call ID`;
  const callId = `${String(turnIndex)}:${id}`;
  const started = delta["type"] === START;
  const call = started ? undefined : state.open.get(callId);
  const turn = started ? state.step : call?.turn;
  const tool = toolNamed(call?.name ?? native);
  if (!stepNumber(turn))
    return started
      ? `a call of ${tool} came before the first step`
      : `a result of ${tool} answers no open call`;
  if (call && call.kind !== "mcp" && !matchesCompletionArgs(call, delta))
    return `a result of ${tool} does not repeat the arguments of its call`;
  try {
    const part = cursorTool(delta, callId, { call, servers, turn });
    return accept(state, part) ?? part;
  } catch (error) {
    // Any other error could quote what the tool got or gave.
    return `${error instanceof CursorToolError ? error.message : "an update cannot be read"} (${tool})`;
  }
}

const writeText = (emit: Emit, text: string, turn: number): void => {
  if (text) writeEvent(emit, { role: "assistant", type: "text", text, turn });
};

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

  const fail = (error: string): void => {
    closed = true;
    emit({ ...endFrame(null, null, null), error });
  };
  const flush = (): void => {
    writeText(emit, text, state.step);
    text = "";
  };
  const onStep = (type: unknown, id: unknown): void => {
    if (!count(id)) fail(badStream("a step has no ID"));
    else if (type === "step-completed") {
      if (!steps.has(id)) fail(badStream("a step ended that did not start"));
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
        fail(badStream("an update has no type"));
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
        if (typeof part === "string") fail(badStream(part));
        else writeEvent(emit, part);
      } else if (type === "text-delta") {
        if (typeof fragment === "string" && state.step > 0) text += fragment;
        else fail(badStream("a text has no text or precedes the first step"));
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
