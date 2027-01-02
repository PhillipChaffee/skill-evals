import type { Case } from "../cases/cases.js";
import type { Side } from "../fair/fair-checks.js";
import { fairCase } from "../fair/fair-checks.js";
import { weightedMean } from "../score/score.js";
import type { CheckResult, RunRecord } from "./run-plan.js";
import { counts } from "./run-plan.js";
import { invalidReason } from "./run.js";

/**
 * Takes the mark off a check result.
 * @param result - The result as it was stored.
 * @returns A copy that says nothing of whether it counts.
 */
function unmarked(result: CheckResult): CheckResult {
  const copy = { ...result };
  delete copy.notCounted;
  return copy;
}
const marksOf = (results: CheckResult[] = []): string =>
  JSON.stringify(results.map(({ notCounted }) => notCounted ?? null));

/**
 * Scores a stored run on the checks that count in this comparison, which may not be those that counted when it was
 * made: the other subject may be another one, or the run may be from a version that counted every check. No check is
 * scored again.
 * @param record - The stored run.
 * @param caseDef - Its case, which says whether the run had hooks that are not the subject's.
 * @param sides - The subjects that are compared now.
 * @returns The record with the marks of `fairCase` and the score that follows; the record itself when no mark changes.
 */
export function recounted(
  record: RunRecord,
  caseDef: Case,
  sides: readonly Side[],
): RunRecord {
  const before = record.preconditions;
  const fair = fairCase(
    {
      ...caseDef,
      turns: null,
      checks: record.checks.map(unmarked),
      ...(before && { preconditions: before.map(unmarked) }),
    },
    sides,
    record.subject,
  );
  // The results went in as checks, and come out with their scores.
  const checks = fair.checks as CheckResult[];
  const preconditions = before && (fair.preconditions as CheckResult[]);
  if (
    marksOf(checks) === marksOf(record.checks) &&
    marksOf(preconditions) === marksOf(before)
  ) {
    return record;
  }
  const next = { ...record, checks, ...(preconditions && { preconditions }) };
  return {
    ...next,
    score:
      invalidReason(next) === null ? weightedMean(checks.filter(counts)) : null,
  };
}
