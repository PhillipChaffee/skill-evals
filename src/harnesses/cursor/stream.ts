import { callsOf, numbered } from "../../transcript.js";
import type { Parsed, TurnState } from "../shared.js";
import { NOT_REPORTED } from "../shared.js";
import type { End } from "./end.js";
import { coherentEnding } from "./end.js";
import type { CursorWireEvent } from "./protocol.js";
import { BAD_STREAM, accept, evidence, isStep, readFrame } from "./protocol.js";

export type { CursorFrame } from "./protocol.js";

/**
 * Reads the stream until the first contradiction. A complete prefix remains available for diagnostics.
 * @param stdout - The worker's protocol output.
 * @returns The valid prefix, witnessed step count, and coherent ending when valid.
 */
function readStream(stdout: string) {
  const state = evidence();
  const parts: CursorWireEvent[] = [];
  const lifecycle = () => parts[0]?.type === "lifecycle";
  const invalid = () => ({
    parts: lifecycle() ? [] : parts,
    end: null,
    steps: 0,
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
  return state.open.size > 0 || !coherentEnding(end, lifecycle(), state.step)
    ? invalid()
    : { parts, end, steps: state.step, invalid: false };
}

/**
 * Reads a worker's versioned JSONL. A successful prompt needs a step; a missing end needs paired calls.
 * @param stdout - Protocol stdout, including a possible last line without a newline.
 * @returns The ordered transcript and terminal values, or a non-scoreable protocol error.
 */
export function parseCursor(stdout: string): Parsed {
  const { parts, end, steps, invalid } = readStream(stdout);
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
    ...(!invalid && steps > 0 && { steps }),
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
