import type { CheckChange } from "./diff-checks.js";
import { checkChanges } from "./diff-checks.js";
import { labelPairs, subjectWarnings, warningsOf } from "./diff-warnings.js";
import type { Results } from "../evaluate.js";
import type { RunRecord } from "../run/run.js";
import type { RunsOf } from "../run-cells.js";
import { runsByCell } from "../run-cells.js";
import { costOf } from "../run-cost.js";
import { mean } from "../stats.js";

/** What one side of a diff says of a case. */
export interface SideCase {
  score: number | null;
  runs: { valid: number; planned: number };
  /**
   * What one run cost on average, judge, decision and failed attempts included, over the runs that reported a cost; null
   * when none did. The sides may have different numbers of runs, so their totals do not compare.
   */
  runCostUsd: number | null;
  /** How long one run took on average; null for no run. */
  runMs: number | null;
}

/** What changed for one case of one harness. */
export interface CaseDiff {
  harness: string;
  caseId: string;
  /** Null when the side has no such case. */
  a: SideCase | null;
  b: SideCase | null;
  newlyFailing: CheckChange[];
  newlyPassing: CheckChange[];
}

/** What changed for one subject label that both results have. */
export interface Section {
  /** The subject label on each side. */
  labels: { a: string; b: string };
  cases: CaseDiff[];
  /** Each harness's suite score on both sides. */
  suites: { harness: string; a: number | null; b: number | null }[];
  totals: { a: Totals; b: Totals };
}

/** What changed between two results. */
export interface Diff {
  /** Why the two are not a fair pair; empty when nothing differs. */
  warnings: string[];
  /** One section for each subject label that both results have. */
  sections: Section[];
}

/** The cost and time of every run on one side. */
export interface Totals {
  runs: number;
  costUsd: number | null;
  durationMs: number;
}

/**
 * Sums up a list of runs.
 * @param records - Run records.
 * @returns How many, what they cost, and how long they took.
 */
function totalsOf(records: readonly RunRecord[]): Totals {
  return {
    runs: records.length,
    costUsd: costOf(records),
    durationMs: records.reduce((sum, record) => sum + record.durationMs, 0),
  };
}

/**
 * Reads one side's runs of a case.
 * @param results - One side.
 * @param where - Which case to read.
 * @param where.harness - The id of the harness whose case is read.
 * @param where.caseId - The id of the case that is read.
 * @param where.label - The subject whose score is read.
 * @param runs - The runs of that harness, case and subject on this side.
 * @returns The case's score and counts, and the cost and time of one run; null when the side has no such case.
 */
function sideCase(
  results: Results,
  where: { harness: string; caseId: string; label: string },
  runs: readonly RunRecord[],
): SideCase | null {
  const { harness, caseId, label } = where;
  const scored = results.suites
    .find((suite) => suite.harness === harness)
    ?.cases.find((one) => one.id === caseId);
  if (scored === undefined) return null;
  const costs = runs.flatMap((run) => costOf([run]) ?? []);
  return {
    score: scored.scores[label] ?? null,
    runs: scored.runs[label] ?? { valid: 0, planned: 0 },
    runCostUsd: costs.length === 0 ? null : mean(costs),
    runMs: runs.length === 0 ? null : mean(runs.map((run) => run.durationMs)),
  };
}

/**
 * Lists the (harness, case) pairs of both sides, the earlier side's first.
 * @param a - The earlier results.
 * @param b - The later results.
 * @returns Each pair once.
 */
function pairsOf(
  a: Results,
  b: Results,
): { harness: string; caseId: string }[] {
  const seen = new Set<string>();
  return [a, b].flatMap((results) =>
    results.suites.flatMap((suite) =>
      suite.cases.flatMap((one) => {
        const key = `${suite.harness}\n${one.id}`;
        if (seen.has(key)) return [];
        seen.add(key);
        return [{ harness: suite.harness, caseId: one.id }];
      }),
    ),
  );
}

/**
 * Compares the runs of one subject label on both sides.
 * @param sides - The earlier and the later results.
 * @param sides.a - The earlier results.
 * @param sides.b - The later results.
 * @param labels - The subject label on each side.
 * @param labels.a - The label on the earlier side.
 * @param labels.b - The label on the later side.
 * @param runsOf - The runs of each side, by harness, case and subject label.
 * @param runsOf.a - The runs of the earlier results.
 * @param runsOf.b - The runs of the later results.
 * @returns The section for that label.
 */
function sectionOf(
  sides: { a: Results; b: Results },
  labels: { a: string; b: string },
  runsOf: { a: RunsOf<RunRecord>; b: RunsOf<RunRecord> },
): Section {
  const { a, b } = sides;
  const harnesses = [...new Set([...a.harnesses, ...b.harnesses])];
  return {
    labels,
    cases: pairsOf(a, b).map((pair) => {
      const runs = {
        a: runsOf.a({ ...pair, subject: labels.a }),
        b: runsOf.b({ ...pair, subject: labels.b }),
      };
      return {
        ...pair,
        a: sideCase(a, { ...pair, label: labels.a }, runs.a),
        b: sideCase(b, { ...pair, label: labels.b }, runs.b),
        ...checkChanges(runs),
      };
    }),
    suites: harnesses.map((harness) => ({
      harness,
      a:
        a.suites.find((one) => one.harness === harness)?.suite[labels.a] ??
        null,
      b:
        b.suites.find((one) => one.harness === harness)?.suite[labels.b] ??
        null,
    })),
    totals: {
      a: totalsOf(a.records.filter((one) => one.subject === labels.a)),
      b: totalsOf(b.records.filter((one) => one.subject === labels.b)),
    },
  };
}

/**
 * Compares two sets of results: the score of each case with its run counts, the checks that started or stopped
 * passing, and the cost and time, for every subject label that both have.
 * @param a - The earlier results.
 * @param b - The later results.
 * @returns The differences, and the warnings that say the two may not be a fair pair: a different model, harness set,
 *   tool version or case hash, or a subject label that only one has.
 */
export function diffResults(a: Results, b: Results): Diff {
  const { pairs, warnings } = labelPairs(a, b);
  const runsOf = { a: runsByCell(a.records), b: runsByCell(b.records) };
  return {
    warnings: [...warningsOf(a, b), ...subjectWarnings(a, b), ...warnings],
    sections: pairs.map((labels) => sectionOf({ a, b }, labels, runsOf)),
  };
}
