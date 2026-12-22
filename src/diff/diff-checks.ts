import { matchChecks } from "../check-match.js";
import type { Check } from "../checks/index.js";
import { describeCheck } from "../checks/index.js";
import type { RunRecord } from "../run/run.js";
import { invalidReason } from "../run/run.js";

/** A check passes for a case when its mean score over the valid runs is at least this. */
const PASSING = 0.5;

/** A check whose pass or fail changed. */
export interface CheckChange {
  description: string;
  /** The mean score over the valid runs on each side. */
  from: number;
  to: number;
}

/** The checks that started or stopped passing. */
export interface CheckChanges {
  newlyFailing: CheckChange[];
  newlyPassing: CheckChange[];
}

/**
 * Takes the mean score of each check over the valid runs of a case. A check is followed by its identity, not by its
 * index, so a run whose checks are in another order still counts toward the right one.
 * @param runs - The runs of the case, for one harness and subject, on one side.
 * @returns The checks of the first valid run and for each its mean score; null when the case has no valid run.
 */
function checkMeans(
  runs: readonly RunRecord[],
): { checks: Check[]; means: (number | undefined)[] } | null {
  const valid = runs.filter((one) => invalidReason(one) === null);
  const [first] = valid;
  if (first === undefined) return null;
  const sums = first.checks.map(() => 0);
  const counts = first.checks.map(() => 0);
  for (const one of valid) {
    const matched = matchChecks(first.checks, one.checks);
    for (const [index, check] of one.checks.entries()) {
      const at = matched[index];
      // A check that was never scored (a reply turn that was not asked) has no score to average.
      if (at === null || at === undefined || check.score === null) continue;
      sums[at] = (sums[at] ?? 0) + check.score;
      counts[at] = (counts[at] ?? 0) + 1;
    }
  }
  return {
    checks: first.checks,
    means: sums.map((sum, index) =>
      counts[index] ? sum / (counts[index] ?? 1) : undefined,
    ),
  };
}

/**
 * Finds the checks of a case that started or stopped passing.
 * @param runs - The runs of one case and harness on each side, each of the subject compared there.
 * @param runs.a - The runs in the earlier results.
 * @param runs.b - The runs in the later results.
 * @returns The checks that pass on one side and not on the other. A check matches one whose every field is equal, and
 *   equal checks match by position.
 */
export function checkChanges(runs: {
  a: readonly RunRecord[];
  b: readonly RunRecord[];
}): CheckChanges {
  const before = checkMeans(runs.a);
  const after = checkMeans(runs.b);
  const failing: CheckChange[] = [];
  const passing: CheckChange[] = [];
  if (before === null || after === null) {
    return { newlyFailing: failing, newlyPassing: passing };
  }
  const matched = matchChecks(before.checks, after.checks);
  for (const [index, check] of after.checks.entries()) {
    const earlier = matched[index];
    const from =
      earlier === null || earlier === undefined
        ? undefined
        : before.means[earlier];
    const to = after.means[index];
    if (from === undefined || to === undefined) continue;
    const change = { description: describeCheck(check), from, to };
    if (from >= PASSING && to < PASSING) failing.push(change);
    if (from < PASSING && to >= PASSING) passing.push(change);
  }
  return { newlyFailing: failing, newlyPassing: passing };
}
