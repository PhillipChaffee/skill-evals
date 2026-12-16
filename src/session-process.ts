import type { RunInput } from "./harnesses/shared.js";
import type { RunEnd } from "./session-end.js";
import { endOf } from "./session-end.js";
import type { Attempt, Prior, SessionInput } from "./session-attempt.js";
import { attempt, notStarted, parseStream } from "./session-attempt.js";

/** A harness process that ran, and how it ended. */
export interface Ran {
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
): Promise<Ran> {
  const made =
    start.failure === null
      ? await attempt(run, input, start.prior)
      : notStarted(start.failure, input.home);
  const end = endOf({
    ...made,
    parsed: parseStream(run.harness, made.stdout),
    onTimeout: run.onTimeout,
  });
  return { attempt: made, end };
}
