import { allChecks } from "../cases/case-checks.js";
import { describeCheck } from "../checks/index.js";
import type { Evaluation } from "../evaluate.js";
import type { RunRecord } from "../run/run.js";
import { invalidReason } from "../run/run.js";
import { runsByCell } from "../run-cells.js";
import { formatScore } from "../score/score.js";
import {
  PASS_AT,
  flakeRate,
  flakeText,
  suiteVerdictCell,
  verdictCell,
} from "./delta.js";
import type { HtmlRow } from "./html-table.js";
import { htmlTable } from "./html-table.js";
import { checkRate } from "./metrics.js";
import type { CaseRow } from "./rows.js";
import { caseRows } from "./rows.js";
import { reasonsByRep } from "./text.js";

// What a suite cell shows when a harness has no comparison entry.
const NO_SUITE = {
  delta: null,
  low: null,
  high: null,
  verdict: null,
  noise: null,
  cases: 0,
  fewest: null,
};
const BELOW = "below";
const PASS = "pass";

/** The columns that the three score tables share. */
interface Columns {
  labels: string[];
  /** One title for each subject: its label, or "Score" when there is one. */
  subjects: string[];
  /** One title for each comparison; none with one subject. */
  verdicts: string[];
  /**
   * Puts the subject's name before a value.
   * @param label - The subject.
   * @param text - The value.
   * @returns "B: text"; the text alone with one subject.
   */
  named: (label: string, text: string) => string;
}

/**
 * Settles the columns that depend on how many subjects there are.
 * @param evaluation - What `evaluate` returned.
 * @param alone - The title of the subject's column when there is one subject.
 * @returns The titles.
 */
function columnsOf(evaluation: Evaluation, alone: string): Columns {
  const labels = evaluation.subjects.map(({ label }) => label);
  const many = labels.length > 1;
  return {
    labels,
    subjects: many ? labels.map((label) => label.toUpperCase()) : [alone],
    verdicts: evaluation.comparisons.map(({ subject }, _at, all) =>
      all.length > 1 ? `Verdict ${subject}` : "Verdict",
    ),
    named: (label, text) => (many ? `${label.toUpperCase()}: ${text}` : text),
  };
}

const runsText = (valid: number, planned: number): string =>
  `${String(valid)} of ${String(planned)} runs`;

/**
 * Writes the suite table.
 * @param evaluation - What `evaluate` returned.
 * @returns One row for each harness, with a score for each subject and a verdict for each comparison.
 */
export function suiteTable(evaluation: Evaluation): string {
  const { labels, subjects, verdicts, named } = columnsOf(evaluation, "Score");
  return htmlTable(
    ["Harness", ...subjects, ...verdicts, "Cases", "Runs"],
    evaluation.suites.map((suite) => ({
      cells: [
        suite.harness,
        ...labels.map((label) => formatScore(suite.suite[label] ?? null)),
        ...evaluation.comparisons.map((compared) =>
          suiteVerdictCell(
            compared.harnesses.find((one) => one.harness === suite.harness)
              ?.suite ?? NO_SUITE,
          ),
        ),
        `${String(suite.applicable)} of ${String(suite.total)} cases`,
        labels.map((label) => {
          const { valid, planned } = suite.runs[label] ?? {
            valid: 0,
            planned: 0,
          };
          return named(label, runsText(valid, planned));
        }),
      ],
    })),
  );
}

/**
 * Words how a case went, for the subject that the bars apply to.
 * @param rows - The case's row for each subject.
 * @param barSubject - The label of that subject.
 * @param hasBar - Whether the case has a pass bar.
 * @returns The worst of: "invalid" and "not run" for any subject, "below its bar". A case with nothing wrong reads
 *   "pass" at a score of 1, and else "bar reached", or with no bar "partial" and, at 0, "fail".
 */
function resultOf(
  rows: CaseRow[],
  barSubject: string,
  hasBar: boolean,
): { text: string; status: CaseRow["status"] | "partial" } {
  const mine = rows.find((row) => row.subject === barSubject);
  const has = (status: CaseRow["status"]): boolean =>
    rows.some((row) => row.status === status);
  if (has("invalid")) return { text: "invalid", status: "invalid" };
  if (mine?.status === BELOW) return { text: "below its bar", status: BELOW };
  for (const status of ["not-run", "not-applicable"] as const) {
    if (has(status)) return { text: status.replace("-", " "), status };
  }
  const score = mine?.score ?? 0;
  if (score >= 1) return { text: PASS, status: PASS };
  if (hasBar) return { text: "bar reached", status: PASS };
  return score > 0
    ? { text: "partial", status: "partial" }
    : { text: "fail", status: BELOW };
}

/**
 * Writes the case table.
 * @param evaluation - What `evaluate` returned.
 * @returns One row for each harness and case, with a score for each subject, one verdict for each comparison, and why the
 *   case did not pass.
 */
export function caseTable(evaluation: Evaluation): string {
  const { labels, subjects, verdicts, named } = columnsOf(evaluation, "Score");
  const groups = new Map<string, CaseRow[]>();
  for (const row of caseRows(evaluation)) {
    const key = `${row.harness}\u0000${row.caseId}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const rows = [...groups.values()].flatMap((mine): HtmlRow[] => {
    const [first] = mine;
    if (first === undefined) return [];
    const { harness, caseId } = first;
    const scored = evaluation.suites
      .find((suite) => suite.harness === harness)
      ?.cases.find((one) => one.id === caseId);
    const deltas = evaluation.comparisons.map((compared) =>
      compared.harnesses
        .find((one) => one.harness === harness)
        ?.cases.find((one) => one.id === caseId),
    );
    const result = resultOf(
      mine,
      evaluation.barSubject,
      scored?.minScore !== undefined ||
        deltas.some((delta) => delta !== undefined && delta.minDelta !== null),
    );
    const why = mine.filter((row) => row.reason !== "");
    return [
      {
        status: result.status,
        cells: [
          caseId,
          harness,
          ...labels.map((label) =>
            formatScore(
              mine.find((row) => row.subject === label)?.score ?? null,
            ),
          ),
          ...deltas.map(verdictCell),
          mine.map((row) =>
            named(row.subject, runsText(row.validRuns, row.plannedRuns)),
          ),
          result.text,
          result.status === "not-applicable"
            ? first.reason
            : why.map((row) => named(row.subject, row.reason)),
        ],
      },
    ];
  });
  return htmlTable(
    ["Case", "Harness", ...subjects, ...verdicts, "Runs", "Result", "Why"],
    rows,
  );
}

/**
 * Finds why a check did not give a run the full score.
 * @param runs - The valid runs of one case and subject.
 * @param index - The check's place among the case's checks.
 * @returns Each different reason once, with its reps.
 */
const reasonsOf = (runs: RunRecord[], index: number): string[] =>
  reasonsByRep(
    runs.flatMap(({ rep, checks }) => {
      const check = checks[index];
      return check === undefined || check.score === null || check.score >= 1
        ? []
        : [{ rep, reason: check.reason ?? "no reason given" }];
    }),
  );

/**
 * Writes the check table.
 * @param evaluation - What `evaluate` returned.
 * @returns One row for each check of each case and harness: how many runs of each subject passed it, how often it flipped,
 *   and why it failed. A row is marked when the subject that the bars apply to failed the check in any run.
 */
export function checkTable(evaluation: Evaluation): string {
  const { labels, subjects, named } = columnsOf(evaluation, "Passed");
  const runsOf = runsByCell(evaluation.records);
  const rows = evaluation.suites.flatMap(({ harness, cases }) =>
    (evaluation.applied[harness] ?? []).flatMap((caseDef) => {
      const scored = cases.find((one) => one.id === caseDef.id);
      const sides = labels.map((label) => ({
        label,
        planned: scored?.runs[label]?.planned ?? 0,
        valid: runsOf({ harness, caseId: caseDef.id, subject: label }).filter(
          (record) => invalidReason(record) === null,
        ),
      }));
      return allChecks(caseDef).map((check, index): HtmlRow => {
        const failed = sides.some(
          ({ label, valid }) =>
            label === evaluation.barSubject &&
            valid.some((run) => (run.checks[index]?.score ?? 1) < PASS_AT),
        );
        return {
          ...(failed ? { status: BELOW } : {}),
          cells: [
            caseDef.id,
            harness,
            describeCheck(check),
            ...sides.map((side) => checkRate(check, index, side)),
            sides.map(({ label, valid, planned }) =>
              named(
                label,
                flakeText(flakeRate(valid, index), {
                  valid: valid.length,
                  planned,
                }),
              ),
            ),
            sides.flatMap(({ label, valid }) =>
              reasonsOf(valid, index).map((reason) => named(label, reason)),
            ),
          ],
        };
      });
    }),
  );
  return htmlTable(
    ["Case", "Harness", "Check", ...subjects, "Flake", "Why it failed"],
    rows,
  );
}
