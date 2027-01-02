import path from "node:path";
import { MIN_RUNS_FOR_VERDICT } from "../comparison.js";
import type { Evaluation } from "../evaluate.js";
import { modelText } from "../models-ran.js";
import { programName } from "../program-name.js";
import { runsByCell } from "../run-cells.js";
import { costOf } from "../run-cost.js";
import type { RunRecord } from "../run/run.js";
import { invalidReason } from "../run/run.js";
import { formatScore } from "../score/score.js";
import { shellWord } from "../shell-word.js";
import { describeSubject } from "../subject/subject.js";
import { PASS_AT } from "./delta.js";
import { renderReport } from "./markdown.js";
import type { Screen } from "./terminal-table.js";
import { comparisonTable, scoreTable } from "./terminal-table.js";
import { oneLine } from "./text.js";
import { fitted, wrap } from "./wrap.js";

const INDENT = "  ";
const COST_DECIMALS = 2;
const LEAST_COST = 0.01;
const REASONS_SHOWN = 3;
const REASON_LENGTH = 300;
// A terminal that tells no width, and the longest line that is easy to read.
const DEFAULT_COLUMNS = 80;
const MOST_COLUMNS = 120;
// The reps that the guide to the report advises when the runs cannot tell the versions apart.
const MORE_REPS = 20;

/** Where the command left its files, for the lines that say what to do next. */
export interface Place {
  /** The Markdown report that this one is short for. */
  report: string;
  /** What `show` reads: the output directory, or a results file. */
  results: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
}

/**
 * Asks a stream whether it is a terminal, and what it can show.
 * @param stream - Standard output.
 * @returns What the terminal can show; null when the stream is a file or a pipe, which get the Markdown report. Node
 *   reads `NO_COLOR`, `FORCE_COLOR` and `TERM`.
 */
export function screenOf(stream: NodeJS.WriteStream): Screen | null {
  // A stream that is no terminal has neither `isTTY` nor the rest.
  if (!(stream as { isTTY?: boolean }).isTTY) return null;
  // A terminal of no known size says 0.
  const columns = stream.columns || DEFAULT_COLUMNS;
  return {
    columns: Math.min(columns, MOST_COLUMNS),
    colors: stream.hasColors(),
  };
}

/**
 * Says what ran.
 * @param evaluation - What `evaluate` returned.
 * @returns One line for each subject, and one for the model, the judge, the runs and what they cost.
 */
function headLines(evaluation: Evaluation): string[] {
  const { subjects, records, model, judge, cases } = evaluation;
  const cost = costOf(records);
  const judged = cases.some(({ checks }) =>
    checks.some(({ type }) => type === "judge"),
  );
  const width = Math.max(...subjects.map(({ label }) => label.length));
  return [
    ...subjects.map((subject) =>
      oneLine(
        `${subject.label.toUpperCase().padEnd(width)} = ${describeSubject(subject).replaceAll("`", "")}`,
      ),
    ),
    [
      `Model: ${modelText(model, records)}`,
      ...(judged ? [`judge: ${judge}`] : []),
      `${String(records.length)} ${records.length === 1 ? "run" : "runs"}`,
      ...(cost === null
        ? []
        : [
            cost < LEAST_COST
              ? "under $0.01"
              : `$${cost.toFixed(COST_DECIMALS)}`,
          ]),
    ].join(", "),
  ];
}

/**
 * Names the sections of the Markdown report that the short one leaves out.
 * @param evaluation - What `evaluate` returned.
 * @returns One line, or nothing when there is none.
 */
function leftOut(evaluation: Evaluation): string[] {
  const here = new Set([
    ...evaluation.harnesses,
    "Common set",
    "Coverage by target skill",
    "Guard cases",
  ]);
  const names = renderReport(evaluation)
    .split("\n")
    .flatMap((line) => /^##+ (.*)$/.exec(line)?.[1] ?? [])
    .filter((name) => !here.has(name));
  const unique = [...new Set(names)];
  return unique.length === 0
    ? []
    : ["", `Also in the full report: ${unique.join("; ")}.`];
}

/**
 * Says which runs do not count, each reason once.
 * @param records - The runs.
 * @returns How many are invalid and the reasons that most of them have; nothing when every run counts.
 */
function invalidLines(records: RunRecord[]): string[] {
  const counts = new Map<string, number>();
  for (const record of records) {
    const reason = invalidReason(record);
    if (reason === null) continue;
    const shown = fitted(oneLine(reason), REASON_LENGTH);
    counts.set(shown, (counts.get(shown) ?? 0) + 1);
  }
  if (counts.size === 0) return [];
  const sorted = [...counts].sort(([, one], [, other]) => other - one);
  const total = sorted.reduce((sum, [, count]) => sum + count, 0);
  const more = sorted.length - REASONS_SHOWN;
  return [
    "",
    `${String(total)} of ${String(records.length)} runs are invalid and do not count:`,
    ...sorted
      .slice(0, REASONS_SHOWN)
      .map(([reason, count]) => `${INDENT}${String(count)}x ${reason}`),
    ...(more > 0
      ? [`${INDENT}and ${String(more)} more reasons, in the full report`]
      : []),
  ];
}

/**
 * Writes the scores over the cases that ran on every harness.
 * @param evaluation - What `evaluate` returned.
 * @returns One line for each harness; nothing for a single harness.
 */
function commonLines(evaluation: Evaluation): string[] {
  const { commonSet, subjects } = evaluation;
  if (!commonSet) return [];
  const count = commonSet.cases.length;
  return [
    "",
    `To compare harnesses, use only the ${count === 1 ? "one case" : `${String(count)} cases`} that ran on all of them:`,
    ...Object.entries(commonSet.suite).map(
      ([harness, scores]) =>
        `${INDENT}${harness}: ${subjects
          .map(
            ({ label }) =>
              `${subjects.length > 1 ? `${label.toUpperCase()} ` : ""}${formatScore(scores[label] ?? null)}`,
          )
          .join(", ")}`,
    ),
  ];
}

/**
 * Explains the verdicts that tell a newcomer least.
 * @param evaluation - What `evaluate` returned.
 * @returns One sentence or two for each such verdict that the tables show.
 */
function meaning(evaluation: Evaluation): string[] {
  const verdicts = new Set(
    evaluation.comparisons
      .flatMap(({ harnesses }) => harnesses)
      .flatMap(({ cases, suite }) => [...cases, suite])
      .map(({ verdict }) => verdict),
  );
  const least = String(MIN_RUNS_FOR_VERDICT);
  const lines = [
    ...(verdicts.has("within noise")
      ? [
          `"within noise": these runs show no clear difference.${evaluation.reps < MORE_REPS ? ` More runs can: --reps ${String(MORE_REPS)}.` : ""}`,
        ]
      : []),
    ...(verdicts.has("too few runs")
      ? [
          `"too few runs": a verdict needs ${least} valid runs on each side.${evaluation.reps < MIN_RUNS_FOR_VERDICT ? ` Use --reps ${least}.` : ""}`,
        ]
      : []),
  ];
  return lines.length === 0 ? [] : ["", ...lines];
}

/**
 * Picks the run that explains most.
 * @param evaluation - What `evaluate` returned.
 * @returns The worst run of a case that got worse, else an invalid run, else the worst run of the subject that the pass
 *   bars apply to; undefined when nothing ran.
 */
function telling(evaluation: Evaluation): RunRecord | undefined {
  const { records, comparisons, barSubject } = evaluation;
  const hurt = new Set(
    comparisons.flatMap(({ harnesses, subject }) =>
      harnesses.flatMap(({ harness, cases }) =>
        cases
          .filter(({ verdict }) => verdict === "hurt")
          .map(({ id }) => JSON.stringify([harness, subject, id])),
      ),
    ),
  );
  const worst = (from: RunRecord[]): RunRecord | undefined =>
    [...from].sort((one, other) => (one.score ?? 0) - (other.score ?? 0))[0];
  return (
    worst(
      records.filter(({ harness, subject, caseId }) =>
        hurt.has(JSON.stringify([harness, subject, caseId])),
      ),
    ) ??
    records.find((record) => invalidReason(record) !== null) ??
    worst(records.filter(({ subject }) => subject === barSubject)) ??
    records[0]
  );
}

/**
 * Writes the next steps.
 * @param evaluation - What `evaluate` returned.
 * @param place - Where the files are.
 * @returns Where the full report is, and the command that shows the run that explains most.
 */
function nextLines(evaluation: Evaluation, place: Place): string[] {
  const near = (target: string): string => {
    const relative = path.relative(place.cwd, target);
    return relative.startsWith("..") || relative === "" ? target : relative;
  };
  const run = telling(evaluation);
  const fine =
    run !== undefined &&
    run.score !== null &&
    run.checks.every(({ score }) => (score ?? 1) >= PASS_AT);
  return [
    "",
    `Full report: ${near(place.report)}`,
    ...(run === undefined
      ? []
      : [
          [
            fine ? "See what the agent did:" : "See why:",
            programName(place.env),
            "show",
            shellWord(near(place.results)),
            shellWord(run.caseId),
            ...(run.rep === 1 ? [] : ["--rep", String(run.rep)]),
          ].join(" "),
        ]),
  ];
}

/**
 * Writes an evaluation for a person at a terminal: what ran, what does not count, the scores, and last the verdicts and
 * what to do next. What it leaves out is in the Markdown report, which it names.
 * @param evaluation - What `evaluate` returned.
 * @param screen - What the terminal can show.
 * @param place - Where the files are.
 * @returns The text.
 */
export function renderTerminal(
  evaluation: Evaluation,
  screen: Screen,
  place: Place,
): string {
  const { subjects, comparisons, records, notRun, partial, belowBar } =
    evaluation;
  const runsOf = runsByCell(records);
  const wrapped = (lines: string[]): string[] =>
    lines.flatMap((line) => wrap(line, screen.columns));
  const tables = evaluation.suites.flatMap((suite) => {
    if (suite.applicable === 0) {
      return ["", `${suite.harness}: no case applies to it`];
    }
    const from = { evaluation, suite, runsOf, screen };
    return comparisons.length === 0
      ? ["", ...scoreTable(subjects[0]?.label ?? "", from)]
      : comparisons.flatMap((one) => ["", ...comparisonTable(one, from)]);
  });
  return [
    "",
    ...wrapped(headLines(evaluation)),
    ...wrapped(leftOut(evaluation)),
    ...wrapped(invalidLines(records)),
    ...(partial === null
      ? []
      : wrapped([
          "",
          `The command stopped early: ${String(notRun.length)} runs did not run. The scores cover the others.`,
        ])),
    ...tables,
    ...wrapped(commonLines(evaluation)),
    ...wrapped(meaning(evaluation)),
    ...(belowBar.length === 0
      ? []
      : [
          "",
          "Below the pass bar:",
          ...wrapped(belowBar.map((l) => INDENT + l)),
        ]),
    // Not wrapped: a command or a path in two pieces cannot be copied.
    ...nextLines(evaluation, place),
  ].join("\n");
}
