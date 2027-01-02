import type { Comparison } from "./comparison.js";
import { failedDeltaBars } from "./comparison.js";
import type { MissedBar, SuiteScore } from "./score/score.js";
import { failedBars } from "./score/score.js";

/**
 * Lists every pass bar that the subject under test did not reach. The exit code and each report read this one list.
 * @param results - The scores, the comparison and the bars.
 * @param results.suites - The scores of every harness.
 * @param results.barSubject - The label of the subject that the bars apply to.
 * @param results.minScore - `--min-score`; null for none.
 * @param results.comparison - The comparison of that subject with the baseline; null for one subject.
 * @param results.minDelta - `--min-delta`; null for none.
 * @returns The bars on scores, then the bars on deltas.
 */
export const missedBars = (results: {
  suites: SuiteScore[];
  barSubject: string;
  minScore: number | null;
  comparison: Comparison | null;
  minDelta: number | null;
}): MissedBar[] => [
  ...failedBars(
    results.suites,
    results.barSubject,
    results.minScore ?? undefined,
  ),
  ...failedDeltaBars(results.comparison, results.minDelta),
];
