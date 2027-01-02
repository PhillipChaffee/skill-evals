import { callsOf, numbered } from "../../transcript.js";
import type { Parsed, TurnState } from "../shared.js";
import { NOT_REPORTED } from "../shared.js";
import type { End } from "./end.js";
import { coherentEnding } from "./end.js";
import type { CursorWireEvent, Evidence } from "./protocol.js";
import {
  accept,
  badStream,
  brokenRule,
  evidence,
  isStep,
  readFrame,
  toolNamed,
} from "./protocol.js";

export type { CursorFrame } from "./protocol.js";

/** What the lines of a stream left so far. */
interface Stream {
  ledger: Evidence;
  parts: CursorWireEvent[];
  end: End | null;
}

const compacted = ({ parts }: Stream): boolean =>
  parts[0]?.type === "lifecycle";

/**
 * Adds one line to the prefix of a stream.
 * @param line - One line of the worker's protocol output.
 * @param state - The ledger, the events so far and the end frame.
 * @returns The rule that the line breaks; null when it breaks none.
 */
function take(line: string, state: Stream): string | null {
  const frame = readFrame(line);
  if (typeof frame === "string") return frame;
  if (state.end) return "a frame follows the end frame";
  if (frame.type === "end") {
    state.end = frame;
    return null;
  }
  if (compacted(state)) return "a frame follows a compaction";
  if (frame.type === "step") {
    if (frame.step !== state.ledger.step + 1) return "a step is out of order";
    state.ledger.step = frame.step;
    return null;
  }
  const broken = accept(state.ledger, frame.event);
  if (broken === null) state.parts.push(frame.event);
  return broken;
}

/**
 * Checks that a whole stream holds together.
 * @param state - What the lines of the stream left.
 * @returns The rule that it breaks, which is the worker's own when it stopped for one; null when it breaks none.
 */
function incomplete(state: Stream): string | null {
  const { end, ledger } = state;
  const [open] = ledger.open.values();
  if (!open && coherentEnding(end, compacted(state), ledger.step)) return null;
  return (
    brokenRule(end?.error) ??
    (open
      ? `a call of ${toolNamed(open.name)} has no result`
      : "the end frame does not fit the steps before it")
  );
}

/**
 * Reads the stream until the first contradiction. A complete prefix remains available for diagnostics.
 * @param stdout - The worker's protocol output.
 * @returns The valid prefix, witnessed step count, and coherent ending when valid; else the error, which names the rule.
 */
function readStream(stdout: string) {
  const state: Stream = { ledger: evidence(), parts: [], end: null };
  let broken: string | null = null;
  for (const line of stdout.split("\n")) {
    if (line === "") continue;
    broken = take(line, state);
    if (broken !== null) break;
  }
  broken ??= incomplete(state);
  return broken === null
    ? { ...state, steps: state.ledger.step, error: null }
    : {
        parts: compacted(state) ? [] : state.parts,
        end: null,
        steps: 0,
        error: badStream(broken),
      };
}

/**
 * Reads a worker's versioned JSONL. A successful prompt needs a step; a missing end needs paired calls.
 * @param stdout - Protocol stdout, including a possible last line without a newline.
 * @returns The ordered transcript and terminal values, or a non-scoreable protocol error.
 */
export function parseCursor(stdout: string): Parsed {
  const { parts, end, steps, error } = readStream(stdout);
  const transcript = numbered(parts);
  return {
    finalText: end?.finalText ?? "",
    transcript,
    toolCalls: callsOf(transcript),
    sessionId: end?.sessionId ?? null,
    tokens: end?.tokens ?? null,
    costUsd: null,
    loaded: NOT_REPORTED,
    error: error ?? (end ? end.error : "no Cursor SDK end frame"),
    hitMaxTurns: end?.hitMaxTurns ?? false,
    unfinished: error === null && !end,
    ...(steps > 0 && { steps }),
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
