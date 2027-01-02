import type { RunInput } from "../harnesses/shared.js";
import type { Ending } from "../retry.js";
import type { RunEnd } from "./session-end.js";
import { endOf } from "./session-end.js";
import { loginHint } from "./login-hint.js";
import type { Attempt, Prior, SessionInput } from "./session-attempt.js";
import { attempt, notStarted, parseStream } from "./session-attempt.js";

/** A harness process that ran, and how it ended. */
export interface ProcessRun {
  attempt: Attempt;
  end: RunEnd;
}

/**
 * Runs one harness process, a single prompt or one turn of a case, and reads how it ended.
 * @param run - The session, with the time this process may take.
 * @param input - What the adapter gets.
 * @param start - Why the harness cannot start, and what an earlier process of the run set up.
 * @param start.failure - Why the harness never starts, such as a failed setup step; null when it does.
 * @param start.prior - What the first process of the run set up; null for the first.
 * @returns The process, and how it ended.
 */
export async function runProcess(
  run: SessionInput,
  input: RunInput,
  start: { failure: string | null; prior: Prior | null },
): Promise<ProcessRun> {
  const made =
    start.failure === null
      ? await attempt(run, input, start.prior)
      : notStarted(start.failure, input.home);
  const end = endOf({
    ...made,
    parsed: parseStream(run.harness, made.stdout),
    onTimeout: run.onTimeout,
  });
  const hint = loginHint(run, end);
  return {
    attempt: made,
    end: hint ? { ...end, error: `${String(end.error)}\n${hint}` } : end,
  };
}

/**
 * Tells how a run ended, for the decision whether to try it again.
 * @param end - The run's error, and who ended it.
 * @param ran - The process that decides: the one that failed or was stopped, else the last; null when none ran.
 * @returns The ending, with what the process's stream and exit show; with no process, no events and no exit.
 */
export const endingOf = (
  end: Pick<RunEnd, "error" | "stoppedBy">,
  ran: ProcessRun | null,
): Ending => ({
  error: end.error,
  stoppedBy: end.stoppedBy,
  agentEvents: ran?.end.parsed.transcript.length ?? 0,
  unfinished: ran?.end.parsed.unfinished === true,
  fault: ran?.attempt.fault ?? null,
  exec: ran?.attempt.exec ?? { kind: null, exit: null, signal: null },
});
