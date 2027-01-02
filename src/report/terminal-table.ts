import { allChecks } from "../cases/case-checks.js";
import type { Case } from "../cases/cases.js";
import { describeCheck } from "../checks/index.js";
import type { CaseDelta, SubjectComparison } from "../comparison.js";
import { formatDelta } from "../delta-format.js";
import type { Evaluation } from "../evaluate.js";
import type { RunsOf } from "../run-cells.js";
import type { RunRecord } from "../run/run.js";
import { invalidReason } from "../run/run.js";
import type { CaseScore, RunCount, SuiteScore } from "../score/score.js";
import { formatScore } from "../score/score.js";
import { checkRate } from "./metrics.js";
import { oneLine } from "./text.js";
import { fitted } from "./wrap.js";

/** What a terminal can show. */
export interface Screen {
  /** The characters that fit on a line. */
  columns: number;
  /** Whether it shows colors. */
  colors: boolean;
}

/** What every table of one harness is built from. */
export interface Tables {
  evaluation: Evaluation;
  suite: SuiteScore;
  /** Every run, by harness, case and subject label. */
  runsOf: RunsOf<RunRecord>;
  screen: Screen;
}

/** One line of a table: the name on the left, and the cells under the titles. */
interface Row {
  name: string;
  cells: string[];
  /** The verdict, the last cell, which has a color; empty for none. */
  verdict: string;
  /** What is said under the row, already fitted. */
  below: string[];
}

type Judged = Pick<CaseDelta, "delta" | "low" | "high" | "verdict">;

const GAP = "  ";
const CHECK_INDENT = "      ";
const SUITE = "Suite";
// How many checks of a case are shown under its row.
const CHECKS_SHOWN = 3;
// The fewest characters of a check that say which one it is.
const CHECK_SHOWN = 20;
const WIDEST_VERDICT = "too few runs".length;
const COLORS: Record<string, string | undefined> = {
  helped: "\u001b[32m",
  hurt: "\u001b[31m",
};
const PLAIN = "\u001b[0m";

/**
 * Colors a verdict.
 * @param verdict - The word.
 * @param screen - What the terminal can show.
 * @returns Green for "helped" and red for "hurt"; the word as it is for any other, and on a terminal without colors.
 */
function colored(verdict: string, screen: Screen): string {
  const color = screen.colors ? COLORS[verdict] : undefined;
  return color === undefined ? verdict : color + verdict + PLAIN;
}

/**
 * Lays out rows under their titles.
 * @param titles - The title over the names, then one over each cell.
 * @param rows - A row for each case, and the one of the suite.
 * @param screen - What the terminal can show.
 * @returns The lines. A name that leaves no room for the cells has a line of its own.
 */
function laidOut(titles: string[], rows: Row[], screen: Screen): string[] {
  const [title = "", ...heads] = titles;
  const columns = [heads, ...rows.map(({ cells }) => cells)];
  const widths = heads.map((_, at) =>
    Math.max(
      ...columns.flatMap((cells) => cells.slice(at, at + 1)).map(lengthOf),
    ),
  );
  const verdicts = rows.some((row) => row.verdict !== "");
  const taken =
    widths.reduce((sum, width) => sum + GAP.length + width, GAP.length) +
    (verdicts ? GAP.length + WIDEST_VERDICT : 0);
  // The title starts where the rows do not: they are indented below it.
  const least = Math.max(SUITE.length, title.length - GAP.length);
  const room = Math.max(least, screen.columns - taken);
  const names = rows.map(({ name }) => name.length).filter((n) => n <= room);
  const width = Math.max(least, ...names);
  const line = (name: string, cells: string[], verdict: string): string =>
    [name, ...cells.map((cell, at) => cell.padStart(widths[at] ?? 0)), verdict]
      .join(GAP)
      .trimEnd();
  return [
    line(title.padEnd(GAP.length + width), heads, ""),
    ...rows.flatMap(({ name, cells, verdict, below }) => {
      const fits = name.length <= width;
      return [
        ...(fits ? [] : [GAP + name]),
        line(
          GAP + (fits ? name : "").padEnd(width),
          cells,
          colored(verdict, screen),
        ),
        ...below,
      ];
    }),
  ];
}

const lengthOf = (text: string): number => text.length;

const scoreIn = (scores: SuiteScore["suite"], label: string): string =>
  formatScore(scores[label] ?? null);

const countIn = (runs: SuiteScore["runs"], label: string): RunCount =>
  runs[label] ?? { valid: 0, planned: 0 };

/** A case of one harness: its file, its scores, and what its row is called. */
interface Named {
  caseDef: Case;
  scored: CaseScore;
  name: string;
}

/**
 * Lists the checks of a case that some run did not pass.
 * @param one - The case, as the harness ran it.
 * @param labels - The subjects of the table.
 * @param tables - What the table is built from.
 * @returns One line for each, with how many runs of each subject passed it; the first few, then how many more there are.
 */
function missedChecks(one: Named, labels: string[], tables: Tables): string[] {
  const { suite, runsOf, screen } = tables;
  const { caseDef, scored } = one;
  const sides = labels.map((label) => ({
    tag: labels.length > 1 ? `${label.toUpperCase()} ` : "",
    planned: countIn(scored.runs, label).planned,
    valid: runsOf({
      harness: suite.harness,
      caseId: caseDef.id,
      subject: label,
    }).filter((record) => invalidReason(record) === null),
  }));
  const missed = allChecks(caseDef).flatMap((check, index) => {
    const missedIt = ({ checks }: RunRecord): boolean =>
      checks[index]?.notCounted === undefined &&
      (checks[index]?.score ?? 1) < 1;
    if (!sides.some(({ valid }) => valid.some(missedIt))) return [];
    const rates = sides
      .map((side) => side.tag + checkRate(check, index, side))
      .join(", ");
    const room = Math.max(
      CHECK_SHOWN,
      screen.columns - CHECK_INDENT.length - rates.length - GAP.length,
    );
    return [
      `${CHECK_INDENT}${rates}${GAP}${fitted(oneLine(describeCheck(check)), room)}`,
    ];
  });
  const more = missed.length - CHECKS_SHOWN;
  return more <= 0
    ? missed
    : [
        ...missed.slice(0, CHECKS_SHOWN),
        `${CHECK_INDENT}and ${String(more)} more ${more === 1 ? "check" : "checks"} that did not always pass`,
      ];
}

/**
 * Names the cases of a harness, guard cases last, as the report does.
 * @param tables - What the table is built from.
 * @returns The cases, in the order of the rows.
 */
function namedCases(tables: Tables): Named[] {
  const { evaluation, suite } = tables;
  const cases = evaluation.applied[suite.harness] ?? [];
  const all = cases.flatMap((caseDef) =>
    suite.cases
      .filter(({ id }) => id === caseDef.id)
      .map((scored) => ({
        caseDef,
        scored,
        name: caseDef.id + (caseDef.guard ? " (guard)" : ""),
      })),
  );
  return [
    ...all.filter(({ caseDef }) => !caseDef.guard),
    ...all.filter(({ caseDef }) => caseDef.guard),
  ];
}

/**
 * Writes the scores of one subject.
 * @param label - The subject's label.
 * @param tables - What the table is built from.
 * @returns The table: a row for each case and one for the suite, with the valid runs behind each.
 */
export function scoreTable(label: string, tables: Tables): string[] {
  const { suite, screen } = tables;
  const row = (
    name: string,
    { scores, runs }: Pick<CaseScore, "scores" | "runs">,
    below: string[],
  ): Row => {
    const { valid, planned } = countIn(runs, label);
    return {
      name,
      cells: [scoreIn(scores, label), `${String(valid)} of ${String(planned)}`],
      verdict: "",
      below,
    };
  };
  const rows = namedCases(tables).map((one) =>
    row(one.name, one.scored, missedChecks(one, [label], tables)),
  );
  const last = row(SUITE, { scores: suite.suite, runs: suite.runs }, []);
  return laidOut(
    [suite.harness, "Score", "Valid runs"],
    [...rows, last],
    screen,
  );
}

/**
 * Writes the change and its range.
 * @param judged - The case's or the suite's entry in the comparison.
 * @returns "+0.12 (−0.03 to +0.27)"; the change alone when the runs are too few to say how sure it is; "n/a" when a side
 *   has no valid run.
 */
const changeText = (judged: Judged): string =>
  judged.delta === null || judged.verdict === "too few runs"
    ? formatDelta(judged.delta)
    : `${formatDelta(judged.delta)} (${formatDelta(judged.low)} to ${formatDelta(judged.high)})`;

/**
 * Writes the comparison of one subject with the baseline.
 * @param compared - The two subjects, and each harness's verdicts on them.
 * @param tables - What the table is built from.
 * @returns The table: a row for each case and one for the suite, with both scores, the change, its 95% range and the
 *   verdict.
 */
export function comparisonTable(
  compared: SubjectComparison,
  tables: Tables,
): string[] {
  const { suite, screen } = tables;
  const labels = [compared.baseline, compared.subject];
  const found = compared.harnesses.find(
    ({ harness }) => harness === suite.harness,
  );
  const cells = (scores: SuiteScore["suite"], judged: Judged | undefined) => ({
    cells: [
      ...labels.map((label) => scoreIn(scores, label)),
      judged === undefined ? "n/a" : changeText(judged),
    ],
    verdict: judged?.verdict ?? "",
  });
  const rows = namedCases(tables).map((one): Row => ({
    name: one.name,
    ...cells(
      one.scored.scores,
      found?.cases.find(({ id }) => id === one.scored.id),
    ),
    below: missedChecks(one, labels, tables),
  }));
  const last = { name: SUITE, ...cells(suite.suite, found?.suite), below: [] };
  const all = [...rows, last];
  const ranged = all.some((row) => row.cells.at(-1)?.includes("("));
  return laidOut(
    [
      suite.harness,
      ...labels.map((label) => label.toUpperCase()),
      ranged ? "Change (95% range)" : "Change",
    ],
    all,
    screen,
  );
}
