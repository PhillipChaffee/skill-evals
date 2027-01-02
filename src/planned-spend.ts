import type { Case } from "./cases/cases.js";
import { uncounted } from "./evaluate-limits.js";
import type { Prepared } from "./prepare.js";
import { caseHash } from "./run/run-key.js";

/** What a command is about to spend money on. */
export interface PlannedSpend {
  /** Each case on each harness that runs it. */
  cases: {
    harness: string;
    caseId: string;
    /** The hash of the case as that harness runs it. */
    hash: string;
    /** The model that the case names for itself; null when it runs on the model of the command. */
    ownModel: string | null;
    /** The runs, over every subject. */
    runs: number;
  }[];
  /** The model of the command; null for the harness's own default. */
  model: string | null;
  /** The parts of the command that report no cost; null when every part does. */
  uncounted: string | null;
  maxCost: number | undefined;
  /** The directory of the earlier command that is continued, which may hold some of the runs; null for a fresh one. */
  resumed: string | null;
}

/**
 * Sums up what a command is about to run.
 * @param prepared - What `prepare` settled.
 * @returns The runs of each case, and what is known of their cost.
 */
export function plannedSpend(prepared: Prepared): PlannedSpend {
  const { context, pairs } = prepared;
  const { selection, parts, model, judgeHarness, judgeApi, cases } = context;
  const { chosen } = selection;
  return {
    cases: chosen.flatMap(({ harness }) =>
      (parts.ran[harness.id] ?? []).map((one: Case) => ({
        harness: harness.id,
        caseId: one.id,
        hash: caseHash(one),
        ownModel: one.model ?? null,
        runs: (one.reps ?? context.reps) * pairs.length,
      })),
    ),
    model: model ?? null,
    uncounted:
      uncounted({ chosen, judgeHarness, judgeApi, cases })?.part ?? null,
    maxCost: context.limits.maxCost,
    resumed: context.resumed ?? null,
  };
}
