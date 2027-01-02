import type { RunRecord } from "./run/run-plan.js";

/** What tells one run of a command from every other. `subject` is the subject's label. */
type RunPlace = Pick<RunRecord, "harness" | "caseId" | "subject" | "rep">;

/**
 * Identifies a run within its command. Two records with one id are of the same run, and wrote the same files.
 * @param run - A run record or a planned run.
 * @returns A key for a map or a set; `runName` is the one for people.
 */
export const runId = (run: RunPlace): string =>
  [run.harness, run.caseId, run.subject, run.rep].join("\n");

/**
 * Names a run in a message.
 * @param run - A run record or a planned run.
 * @returns The harness, the case, and the subject's label with the rep, such as `claude-code greet/hello b2`.
 */
export const runName = (run: RunPlace): string =>
  `${run.harness} ${run.caseId} ${run.subject}${String(run.rep)}`;
