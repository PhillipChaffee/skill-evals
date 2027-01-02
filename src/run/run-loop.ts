import type { Case } from "../cases/cases.js";
import { openCache, scopedCache } from "../cache.js";
import { killRunning } from "../exec.js";
import type { Gate, Limits, StopReason } from "../gate.js";
import { createGate } from "../gate.js";
import type { Located } from "../harnesses/index.js";
import { fairCase } from "../fair/fair-checks.js";
import { skillsLacking } from "../fair/opened.js";
import { recounted } from "./recount.js";
import { runKey } from "./run-key.js";
import type { Progress } from "../progress.js";
import { etaOf } from "../progress.js";
import type { Judge, RunPlan, RunRecord } from "./run.js";
import type { RunSettings } from "./run-plan.js";
import { retryText, runWithRetries } from "./run-retry.js";
import { pool, turnsOf } from "../schedule.js";
import { slotsOf } from "../slots.js";
import { onInterrupt } from "../scope.js";
import { throttled } from "../throttle.js";
import type { Store } from "../store.js";
import { runName } from "../run-id.js";
import { slotName } from "../store.js";
import type { Subject } from "../subject/subject.js";
import { redact } from "../secrets.js";
import { loadsOf } from "../subject/subject.js";

/** What the runs of a plan are made from. */
export interface PlanBase {
  chosen: Located[];
  judgeOf: (located: Located) => Judge;
  /** For each harness id, the cases it runs. */
  applied: Record<string, Case[]>;
  reps: number;
  subjects: Subject[];
  /** How many runs may be in flight at once. */
  jobs: number;
  /** The retries and the cost and time limits of the command. */
  limits: Limits;
  /** The settings that every run gets as they are; each key is set, to undefined when the command has no value. */
  settings: Required<RunSettings>;
}

/** The runs to make, in order: for each harness, each case, each rep, each subject. */
export interface Plan extends PlanBase {
  useCache: boolean;
  /** Where each finished run is kept. */
  store: Store;
  /** The records of an earlier command that a run may reuse, by `slotName`. Empty for a fresh run. */
  reused: Map<string, RunRecord>;
  /**
   * Called with every record so far, in plan order, so that `results.json` can be rewritten; with "error" when a run
   * threw and the command ends.
   */
  flush: (records: RunRecord[], reason?: "error" | "interrupted") => void;
  /**
   * Called with each run's record as soon as the run ends, in the order the runs end: whether it was reused, and how
   * far the command has got.
   */
  onRun:
    | ((
        record: RunRecord,
        info: { reused: boolean; progress: Progress },
      ) => void)
    | undefined;
  /** When the command started, on the clock `runAll` gets; `--max-duration` counts from here. Default: when `runAll` starts. */
  began?: number | undefined;
  /** The wait after a rate limit, per attempt, in milliseconds. Default: `RATE_LIMIT_BACKOFF_MS`. For tests. */
  rateLimitBackoffMs?: number | undefined;
}

/** What `runAll` returns. */
export interface PlanRun {
  /** The finished runs in plan order. A run that never started, because a limit was reached, is not here. */
  records: RunRecord[];
  /** Why the command stopped before the end, or ended with graders skipped; null when it ran to the end. "rejected": the judge or the decision model would reject every request. */
  stopped: StopReason | "rejected" | null;
}

/** One run of a plan with its key. */
export interface Planned {
  subject: Subject;
  run: RunPlan;
  key: string;
}

/** The least time between two rewrites of `results.json` while runs end. */
export const FLUSH_INTERVAL_MS = 10_000;

/**
 * Makes the run of every slot of a plan, and names it. The key is that of the case as written: which checks count in
 * the comparison does not change what a run is, so a run can be reused against another subject.
 * @param plan - What the runs are made from.
 * @returns Every run in plan order, with its key and its case marked by `fairCase`. No run has a judge cache yet.
 */
export const runsOf = (plan: PlanBase): Planned[] =>
  slotsOf(plan).map(({ located, caseDef, rep, subject }) => {
    const run: RunPlan = {
      ...located,
      ...plan.settings,
      subject,
      caseDef,
      rep,
      lacks: skillsLacking(subject.label, plan.subjects),
      judge: plan.judgeOf(located),
    };
    const key = runKey(run);
    const fair = fairCase(caseDef, plan.subjects, subject.label);
    return { subject, run: { ...run, caseDef: fair }, key };
  });

/** What a command knows while it runs. */
interface Tally {
  planned: Planned[];
  /** The record of each planned run, in plan order; undefined until the run is finished or reused. */
  finished: (RunRecord | undefined)[];
  gate: Gate;
  /** The wall time of each run that this command finished, retries included. */
  durations: number[];
  /** Why the judge or the decision model would reject every further request; null while none has said so. */
  rejected: string | null;
}

/**
 * Lists the finished runs.
 * @param tally - What the command knows.
 * @returns The records so far, in plan order.
 */
const sofar = (tally: Tally): RunRecord[] =>
  tally.finished.filter((each) => each !== undefined);

/**
 * Tells how far the command has got.
 * @param tally - What the command knows.
 * @param jobs - How many runs are in flight at once.
 * @param done - How many runs are finished. Default: every one that is.
 * @returns The progress, with the spend of this command's attempts only.
 */
const progressOf = (
  tally: Tally,
  jobs: number,
  done = sofar(tally).length,
): Progress => ({
  done,
  total: tally.planned.length,
  spentUsd: tally.gate.spent(),
  unreported: tally.gate.unreported(),
  etaMs: etaOf(tally.planned.length - done, tally.durations, jobs),
});

/**
 * Makes the job of each run that is not reused: it makes the run with its retries, writes its line, and tells the caller.
 * @param plan - What to run.
 * @param tally - What the command knows; each job adds to it.
 * @param shared - The judge cache, the throttled flush of `results.json`, and the clock.
 * @param shared.cache - The judge cache, read at the start.
 * @param shared.flushSoon - Rewrites `results.json` when the interval has passed.
 * @param shared.clock - The time in milliseconds.
 * @returns The jobs, in plan order, each with the subject that it puts in the temp directory.
 */
const jobsOf = (
  plan: Plan,
  tally: Tally,
  shared: {
    cache: ReturnType<typeof openCache>;
    flushSoon: (records: RunRecord[]) => void;
    clock: () => number;
  },
): { subject: Subject; start: () => Promise<void> }[] =>
  tally.planned.flatMap(({ run, key, subject }, index) =>
    tally.finished[index] !== undefined
      ? []
      : [
          {
            subject,
            start: async (): Promise<void> => {
              const slot = slotName(key, subject.label);
              const began = shared.clock();
              const { record, attempt } = await runWithRetries(
                {
                  ...run,
                  cache: scopedCache(shared.cache, slot),
                  breached: tally.gate.reached,
                  onRejected: (reason) => {
                    tally.rejected ??= reason;
                  },
                },
                {
                  retries: plan.limits.retries,
                  gate: tally.gate,
                  backoffMs: plan.rateLimitBackoffMs,
                  onRetry: (failed) => {
                    const name = runName({
                      harness: run.harness.id,
                      caseId: run.caseDef.id,
                      subject: subject.label,
                      rep: run.rep,
                    });
                    console.error(
                      `skill-evals: ${name}: ${redact(retryText(failed))}, ${String(failed.attempt)} of ${String(plan.limits.retries)}`,
                    );
                  },
                },
              );
              tally.durations.push(shared.clock() - began);
              plan.store.append({ ...record, key, attempt });
              tally.finished[index] = record;
              shared.flushSoon(sofar(tally));
              plan.onRun?.(record, {
                reused: false,
                progress: progressOf(tally, plan.jobs),
              });
            },
          },
        ],
  );

/**
 * Sums up a command whose runs are over.
 * @param plan - What was run.
 * @param tally - What the command knows.
 * @returns The records, and why the command stopped early, if it did: the reason that `check` said "stop" with, or the
 *   reached limit when a run in flight had its graders skipped. Warns once when a budget counted runs with no cost.
 */
function ended(plan: Plan, tally: Tally): PlanRun {
  const missing = tally.gate.unreported();
  if (plan.limits.maxCost !== undefined && missing > 0) {
    console.error(
      `skill-evals: warning: ${String(missing)} costs were not reported (agent attempts and judge replies); the budget counts only reported costs`,
    );
  }
  const records = sofar(tally);
  if (tally.rejected !== null) {
    const { outDir } = plan.settings;
    console.error(
      `skill-evals: stopped after ${String(records.length)} of ${String(tally.planned.length)} runs, because no further run could be scored: ${tally.rejected}. Fix the key, the credit or the model. Then \`skill-evals rejudge ${outDir}\` scores the finished runs without starting the agent again, and --resume ${outDir} makes the runs that are left, and the unscored ones again. To go on with another judge, give it to rejudge; --resume needs the judge of this command`,
    );
    return { records, stopped: "rejected" };
  }
  const skipped = records.some((record) => record.skippedGraders === true);
  const { gate } = tally;
  return {
    records,
    stopped: gate.stopped() ?? (skipped ? gate.reached() : null),
  };
}

/**
 * Makes every run of a plan, `jobs` at a time, and only runs of one version of the skills at the same time. Each run has its own home, workspace and copy of the subject; the
 * records, the judge cache and the results files are written from this process only. `flush` is called once after
 * the reused records are placed, then at most every `FLUSH_INTERVAL_MS`; the caller writes the last one. Before each
 * launch and each retry the gate of `plan.limits` is asked: after it says "stop" no run starts, and those in flight
 * finish, with their judged and decision checks skipped. No run starts either once the judge or the decision model has
 * rejected a request that it would reject for every run. On a signal the harness processes are killed and
 * `flush` is called with "interrupted" before the process exits.
 * @param plan - What to run.
 * @param clock - The time in milliseconds, for the rate of `flush`, the time limit and the estimate. Default: the system clock.
 * @returns The records in plan order, whatever order the runs ended in, and why the command stopped early, if it did.
 */
export async function runAll(
  plan: Plan,
  clock: () => number = Date.now,
): Promise<PlanRun> {
  const planned = runsOf(plan);
  const tally: Tally = {
    planned,
    finished: planned.map(({ key, subject, run }) => {
      const stored = plan.reused.get(slotName(key, subject.label));
      return stored && recounted(stored, run.caseDef, plan.subjects);
    }),
    gate: createGate(plan.limits, clock, plan.began),
    durations: [],
    rejected: null,
  };
  plan.flush(sofar(tally));
  for (const [index, record] of sofar(tally).entries()) {
    const progress = progressOf(tally, plan.jobs, index + 1);
    plan.onRun?.(record, { reused: true, progress });
  }
  const shared = {
    // Read at the start, and added to after each judged answer.
    cache: openCache(plan.settings.outDir, plan.useCache),
    flushSoon: throttled(
      (records: RunRecord[]) => {
        plan.flush(records);
      },
      FLUSH_INTERVAL_MS,
      clock,
    ),
    clock,
  };
  // The harnesses go first, so that nothing writes while the results are; the lock is released when the process exits.
  const off = onInterrupt(() => {
    killRunning();
    plan.flush(sofar(tally), "interrupted");
    console.error(
      `skill-evals: interrupted after ${String(sofar(tally).length)} of ${String(planned.length)} runs; continue with --resume ${plan.settings.outDir}`,
    );
  });
  try {
    // An agent can read the temp directory, so no other version may be in it while the agent runs.
    for (const turn of turnsOf(jobsOf(plan, tally, shared), plan.jobs, (job) =>
      loadsOf(job.subject),
    )) {
      await pool(
        turn.map(({ start }) => start),
        plan.jobs,
        () => (tally.rejected === null ? tally.gate.check() : "stop"),
      );
    }
  } catch (error) {
    // The file must not go on saying "running" for a command that has ended.
    plan.flush(sofar(tally), "error");
    throw error;
  } finally {
    off();
  }
  return ended(plan, tally);
}
