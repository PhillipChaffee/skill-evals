import type { RunInput } from "../harnesses/shared.js";
import { budgeted } from "../checks/pattern.js";
import { messageOf } from "../scope.js";
import { MS_PER_SECOND } from "../seconds.js";
import type { RunEnd } from "../session/session-end.js";
import { inputOf } from "../session/session-attempt.js";
import type { Dirs, SessionInput } from "../session/session-attempt.js";
import type { ProcessRun } from "../session/session-process.js";
import { runProcess } from "../session/session-process.js";
import type { Snapshot } from "../snapshot.js";
import { diffSnapshots, snapshot } from "../snapshot.js";
import { withPreamble } from "../history/history.js";
import type { Seeded } from "../history/history-plant.js";
import { lifecyclePart, numbered } from "../transcript.js";
import { emptyParse } from "./turn-merge.js";
import { unasked } from "./turn-reply.js";
import type { State, Step, TurnsRun } from "./turn-result.js";
import { NO_CHANGES, mergeSteps, unnumbered } from "./turn-result.js";
import type { TurnRecord } from "./turn-outcome.js";
import type { Turn } from "./turn-spec.js";
import { describeTurn } from "./turn-spec.js";

/**
 * Returns the zero-based indices of prompt turns that actually ran (excluding skips and lifecycle events).
 * @param userTurns - Recorded user turns from a multi-turn run, or null/undefined for a single prompt.
 * @returns Zero-based prompt turn indices requiring MCP discovery receipts.
 */
export const sentPromptIndices = (
  userTurns: readonly TurnRecord[] | null | undefined,
): number[] =>
  userTurns?.flatMap(({ kind, skipped, turn }) =>
    kind === "prompt" && skipped === null ? [turn - 1] : [],
  ) ?? [0];

/** Where a turn is: the run's directories, the turn, its place and where the run stands. */
interface Place {
  dirs: Dirs;
  turn: Turn;
  /** The turn's place in the case's list, from 0. */
  index: number;
  state: State;
  /** The block that goes in front of the first message when the case's history is in `preamble` mode; null otherwise. */
  preamble: string | null;
}

/**
 * Starts the record of a turn.
 * @param turn - Any turn.
 * @param index - The turn's place, from 0.
 * @returns The record of the turn, before it has run.
 */
function startRecord(turn: Turn, index: number): TurnRecord {
  const base = {
    turn: index + 1,
    skipped: null,
    finalText: "",
    loaded: null,
    sessionId: null,
  };
  if ("prompt" in turn) return { ...base, kind: "prompt" };
  if ("invoke" in turn) return { ...base, kind: "invoke" };
  if ("reply" in turn) return { ...base, kind: "reply" };
  return { ...base, kind: "event", event: turn.event };
}

/**
 * Works out what is sent to the harness for a turn.
 * @param turn - The turn to send.
 * @param run - The case's session, whose harness may have a user syntax.
 * @returns The text: the prompt, the user's syntax for an invocation, or null for an event.
 * @throws {Error} For an invocation on a harness with no user syntax, which applicability keeps out.
 */
function sentText(turn: Turn, run: SessionInput): string | null {
  if ("prompt" in turn) return turn.prompt;
  if ("reply" in turn) return turn.reply.prompt;
  if ("event" in turn) return null;
  const text = run.harness.userInvocation?.(turn.invoke);
  if (text === undefined) {
    throw new Error(`${run.harness.id} has no user syntax to invoke a skill`);
  }
  return text;
}

/**
 * Builds what the adapter gets for one turn.
 * @param run - The case's session.
 * @param place - Where the turn is.
 * @returns The input of `invocation`, with the session to continue.
 */
function inputFor(run: SessionInput, place: Place): RunInput {
  const { turn, index, state } = place;
  const sent = sentText(turn, run);
  // The block goes in front of a first message that is the user's own text, never in front of a slash command.
  const message =
    index === 0 && "prompt" in turn && sent !== null
      ? withPreamble(place.preamble, sent)
      : sent;
  return inputOf(run, place.dirs, {
    prompt: message ?? "",
    turn: {
      index,
      message,
      invoke: "invoke" in turn ? turn.invoke : null,
      event: "event" in turn && turn.event === "compact" ? "compact" : null,
    },
    session: state.session,
  });
}

/**
 * Makes the step of a turn that is not sent.
 * @param record - The turn's record.
 * @param why - The cause, in words: what stopped the run.
 * @returns The step, with the turn marked as skipped because the run was stopped.
 */
const skippedStep = (record: TurnRecord, why: string): Step => ({
  record: { ...record, skipped: "stopped", why },
  parsed: emptyParse(),
  ran: null,
  changes: NO_CHANGES,
});

/**
 * Makes the step of a conditional reply that is not sent because the agent did not ask.
 * @param record - The turn's record, of kind `reply`.
 * @param why - What the agent did instead, in words.
 * @returns The step, with the turn marked as skipped "not asked". The run goes on: later turns are sent.
 */
const unaskedStep = (record: TurnRecord, why: string): Step => ({
  record: { ...record, skipped: "not asked", why },
  parsed: emptyParse(),
  ran: null,
  changes: NO_CHANGES,
});

/**
 * Carries out a lifecycle event that needs no harness process: the runner drops or keeps the session itself.
 * @param record - The turn's record, of kind `event`.
 * @param state - Where the run stands; a `clear` forgets the session.
 * @returns The step, whose transcript holds one `lifecycle` event.
 */
function runnerEvent(record: TurnRecord, state: State): Step {
  if (record.event === "clear") {
    state.continuing = false;
    state.session = null;
    // A reply answers a question of the session it was asked in.
    state.sent = { turn: 0, parsed: emptyParse() };
  }
  const events = numbered([lifecyclePart(record.event ?? "resume")]);
  return {
    record,
    parsed: emptyParse(events),
    ran: null,
    changes: NO_CHANGES,
  };
}

/**
 * Tells why a turn cannot be sent yet, when it would continue a session that no earlier turn named.
 * @param state - Where the run stands.
 * @returns The message of the failure; null when the turn may go.
 */
const lackOf = (state: State): string | null =>
  state.continuing && state.session === null
    ? `turn ${String(state.last)} gave no session id to continue`
    : null;

/**
 * Tells how long a process turn may take.
 * @param run - The case's session.
 * @param state - Where the run stands.
 * @returns The seconds this turn may take: `timeoutSeconds`, or exactly what is left of the whole run's time when that
 *   is less; 0 when none is left.
 */
function secondsLeft(run: SessionInput, state: State): number {
  const left = state.cap - state.spent / MS_PER_SECOND;
  return Math.max(0, Math.min(run.timeoutSeconds, left));
}

/**
 * Notes how a process turn ended, and whether it stops the run.
 * @param ran - The process and how it ended.
 * @param state - Where the run stands; updated with the session and any stop.
 * @param turn - The turn's number, from 1.
 */
function settle(ran: ProcessRun, state: State, turn: number): void {
  const { end } = ran;
  state.spent += ran.attempt.durationMs;
  state.prior ??= ran.attempt.prior;
  state.last = turn;
  state.continuing = true;
  state.session = end.parsed.sessionId;
  if (end.error !== null || end.stoppedBy !== "agent") {
    const how =
      end.stoppedBy === "agent" ? "failed" : `stopped at ${end.stoppedBy}`;
    state.stop = {
      stoppedBy: end.stoppedBy,
      error: end.error,
      why: `turn ${String(turn)} ${how}`,
    };
  }
}

/**
 * Checks that a compaction left its mark.
 * @param end - How the turn ended.
 * @returns A failed end when the stream shows no `compact` lifecycle event: nothing says it happened.
 */
function compacted(end: RunEnd): RunEnd {
  const shown = end.parsed.transcript.some(
    (event) => event.type === "lifecycle" && event.name === "compact",
  );
  return shown || end.error !== null
    ? end
    : { ...end, error: "the harness did not report the compaction" };
}

/**
 * Holds a finished turn to what the runner asked of it.
 * @param end - How the turn ended.
 * @param asked - What the turn was given.
 * @param asked.given - The session id the process was told to continue; null when it started a new session.
 * @param asked.turn - The turn's number, from 1.
 * @param asked.shortened - Whether the whole run's time limit, not `timeoutSeconds`, set the turn's time.
 * @param asked.cap - The whole run's time limit in seconds.
 * @returns The end, failed when the process reported another session than the one it was given, and with the whole
 *   run's limit in the words of a timeout that it caused.
 */
function checked(
  end: RunEnd,
  asked: {
    given: string | null;
    turn: number;
    shortened: boolean;
    cap: number;
  },
): RunEnd {
  const reported = end.parsed.sessionId;
  if (
    end.error === null &&
    asked.given !== null &&
    reported !== null &&
    reported !== asked.given
  ) {
    return {
      ...end,
      error: `turn ${String(asked.turn)} continued session ${asked.given} but reported ${reported}`,
    };
  }
  return end.stoppedBy === "timeout" && asked.shortened && end.error !== null
    ? { ...end, error: `timed out after ${String(asked.cap)} s` }
    : end;
}

/**
 * Finds out whether the run can go on to a turn. It changes nothing: the caller records the stop.
 * @param run - The case's session.
 * @param place - Where the turn is.
 * @param record - The turn's record.
 * @returns Why the turn is to be skipped: the stop the run already has, or a new one when it cannot continue its
 *   session or is out of time; null when the turn can run.
 */
function blocked(
  run: SessionInput,
  place: Place,
  record: TurnRecord,
): State["stop"] {
  const { state } = place;
  if (state.stop !== null) return state.stop;
  const keepsSession = record.kind === "event" && record.event === "clear";
  const lack = keepsSession ? null : lackOf(state);
  if (lack !== null) return { stoppedBy: "agent", error: lack, why: lack };
  const processes = !(record.kind === "event" && record.event !== "compact");
  if (!processes || secondsLeft(run, state) !== 0) return null;
  const error =
    run.onTimeout === "score" ? null : `timed out after ${String(state.cap)} s`;
  return {
    stoppedBy: "timeout",
    error,
    why: "the run's time limit was reached",
  };
}

/**
 * Runs one turn of the case.
 * @param run - The case's session.
 * @param place - Where the turn is.
 * @returns What the turn left.
 */
async function runTurn(run: SessionInput, place: Place): Promise<Step> {
  const { turn, index, state } = place;
  const record = startRecord(turn, index);
  // A reply that is not asked needs no process, so a time limit does not stop it; a stopped run still does.
  const why =
    state.stop === null && "reply" in turn
      ? await budgeted(() => unasked(turn.reply, state.sent))
      : null;
  if (why !== null) return unaskedStep(record, why);
  const stop = blocked(run, place, record);
  if (stop !== null) {
    state.stop = stop;
    return skippedStep(record, stop.why);
  }
  if (record.kind === "event" && record.event !== "compact") {
    return runnerEvent(record, state);
  }
  const seconds = secondsLeft(run, state);
  const made = await runProcess(
    { ...run, timeoutSeconds: seconds },
    inputFor(run, place),
    state,
  );
  // Only the first process can be kept from starting.
  state.failure = null;
  const ran = {
    ...made,
    end: checked(record.event === "compact" ? compacted(made.end) : made.end, {
      given: state.session,
      turn: record.turn,
      shortened: seconds < run.timeoutSeconds,
      cap: state.cap,
    }),
  };
  settle(ran, state, record.turn);
  const { parsed } = ran.end;
  if (record.kind !== "event") {
    state.sent = { turn: record.turn, parsed };
  }
  return {
    record: {
      ...record,
      finalText: parsed.finalText,
      loaded: parsed.loaded,
      sessionId: parsed.sessionId,
      askedUser: parsed.askedUser ?? null,
    },
    parsed: ran.end.parsed,
    ran,
    changes: NO_CHANGES,
  };
}

/**
 * Takes the workspace changes of a turn, by a hash of the workspace after it.
 * @param step - The turn's step, which gets its `changes`.
 * @param state - Where the run stands; its snapshot moves to the workspace as the turn left it.
 * @param workspace - The run's workspace.
 * @returns The step, with what the turn changed. A turn that ran nothing changed nothing.
 */
function withChanges(step: Step, state: State, workspace: string): Step {
  if (step.ran === null) return step;
  const after = snapshot(workspace);
  const changes = diffSnapshots(state.workspace, after);
  state.workspace = after;
  return { ...step, changes };
}

/**
 * Runs a case: its single prompt, or its turns. A single prompt goes to the harness as a first turn does, and its run
 * is what that process left. Turns run as one harness process each, in one workspace and one home. Each continues the
 * session of the turn before by the adapter's own means. The run goes on until a turn fails, is stopped at `maxTurns`
 * or by a time limit, or gives no session id for the next to continue; the turns after it are not sent and are
 * recorded as skipped. `timeoutSeconds` applies to each turn, and the whole run has `totalTimeoutSeconds`, or
 * `timeoutSeconds` times the number of turns.
 * @param run - The case's session.
 * @param start - Where the run is, and how it starts.
 * @param start.dirs - Where the run is.
 * @param start.seed - The workspace before the first turn.
 * @param start.failure - Why the harness cannot start, such as a failed setup step; null when it can.
 * @param start.seeded - What planting the case's history left: the session to resume, or the block for the first message.
 * @returns The result, with each turn's record and workspace changes for a case with `turns`.
 * @throws {Error} For an exception while a turn was run, naming the turn.
 */
export async function runTurns(
  run: SessionInput,
  start: {
    dirs: Dirs;
    seed: Snapshot;
    failure: string | null;
    seeded: Seeded;
  },
): Promise<TurnsRun> {
  const state: State = {
    // A history written natively is the session that the first turn resumes.
    session: start.seeded.session,
    continuing: false,
    last: 0,
    stop: null,
    prior: null,
    failure: start.failure,
    sent: { turn: 0, parsed: emptyParse() },
    workspace: start.seed,
    cap:
      run.totalTimeoutSeconds ?? run.timeoutSeconds * (run.turns?.length ?? 1),
    spent: 0,
  };
  const where = { dirs: start.dirs, state, preamble: start.seeded.preamble };
  if (!run.turns) {
    const turn = { prompt: run.prompt, file: "prompt.md", checks: [] };
    const input = inputFor(run, { ...where, turn, index: 0 });
    return unnumbered(await runProcess(run, input, state));
  }
  const steps: Step[] = [];
  for (const [index, turn] of run.turns.entries()) {
    try {
      const step = await runTurn(run, { ...where, turn, index });
      steps.push(withChanges(step, state, start.dirs.workspace));
    } catch (error) {
      throw new Error(
        `turn ${String(index + 1)} (${describeTurn(turn)}): ${messageOf(error)}`,
        { cause: error },
      );
    }
  }
  return mergeSteps(steps, state);
}
