import path from "node:path";
import { requireApproved } from "../approval.js";
import type { Evaluation, EvaluateOptions } from "../evaluate.js";
import { evaluate } from "../evaluate.js";
import type { Progress } from "../progress.js";
import { progressText } from "../progress.js";
import type { Project } from "../project.js";
import { withConfig } from "../project.js";
import { oneLine } from "../report/text.js";
import { emitReports, printSummary } from "../report/emit.js";
import { reportFormats } from "../report/formats.js";
import { runName } from "../run-id.js";
import type { RunRecord } from "../run/run.js";
import { invalidReason } from "../run/run.js";
import { formatScore } from "../score/score.js";
import { sourceChangedMessage } from "../subject/subject.js";
import { exposureLines } from "../exposure.js";
import { printPlan } from "./plan.js";
import { redact } from "../secrets.js";
import { spendLines } from "./spend.js";

// What the progress line of a scored run says when the runner ended it.
const STOPS = {
  agent: "",
  maxTurns: " (stopped at maxTurns)",
  timeout: " (timed out, scored)",
};

/**
 * Words why a command stopped before the end.
 * @param evaluation - What the command made.
 * @returns One line: the limit that was reached, how many runs finished, and how to continue; null for a stop that was
 *   already explained when it happened.
 */
function stoppedMessage(
  evaluation: Pick<Evaluation, "partial" | "records" | "outDir">,
): string | null {
  const reason = evaluation.partial?.reason;
  if (reason === undefined || reason === "rejected") return null;
  const limit = reason === "budget" ? "--max-cost" : "--max-duration";
  return `skill-evals: stopped at ${limit} after ${String(evaluation.records.length)} finished runs; continue with --resume ${evaluation.outDir}`;
}

/**
 * Makes the runs of a command, prints one line for each finished run to standard error, and prints its report to standard
 * output.
 * @param given - What to evaluate.
 * @param project - Where the config file and the default cases directory are.
 * @returns What `evaluate` returned. Its files are written, and the line that names `summary.json` is printed.
 */
export async function execute(
  given: EvaluateOptions,
  project: Project,
): Promise<Evaluation> {
  const onRun = (
    record: RunRecord,
    info: { reused: boolean; progress: Progress },
  ): void => {
    const reason = invalidReason(record);
    const outcome =
      reason !== null
        ? oneLine(reason)
        : `score ${formatScore(record.score)}${STOPS[record.stoppedBy ?? "agent"]}`;
    console.error(
      redact(
        `${runName(record)}: ${outcome}${info.reused ? " (reused)" : ""} ${progressText(info.progress)}`,
      ),
    );
  };
  const configured = withConfig(project, given);
  const formats = reportFormats(configured);
  const evaluation = await evaluate({
    ...given,
    onRun,
    // Before any harness starts: the prompts of a directory this machine has not seen run with full permissions.
    approve: ({ spend, ...what }) => {
      for (const line of spendLines(spend)) {
        console.error(`skill-evals: ${line}`);
      }
      return requireApproved(
        { ...what, exposes: exposureLines(configured) },
        { yes: given.yes, automatic: configured.casesFrom !== "flag" },
      );
    },
    // Before summary.json, so that a report that cannot be written is an error that the summary says.
    onFinal: (done) => emitReports(done, formats),
  });
  console.error(
    `skill-evals: wrote ${path.join(evaluation.outDir, "summary.json")}`,
  );
  if (evaluation.sourceChanged.length > 0) {
    console.error(
      `skill-evals: warning: ${sourceChangedMessage(evaluation.sourceChanged)}`,
    );
  }
  const stopped = stoppedMessage(evaluation);
  if (stopped !== null) console.error(stopped);
  // Last, because the end of the output is what a person at a terminal sees. It names the missed bars itself.
  if (!printSummary(evaluation, formats, project)) {
    for (const line of evaluation.belowBar) {
      console.error(`skill-evals: below the pass bar: ${line}`);
    }
  }
  return evaluation;
}

/**
 * Runs the suite, prints its report to standard output, and prints one line for each finished run to standard error.
 * @param options - What to evaluate; with `dryRun`, the plan is printed and nothing runs.
 * @param project - Where the config file and the default cases directory are.
 * @returns The exit code: 0 for `dryRun`; else `evaluation.exit`, from `exitCodeOf`: 4 when `--max-cost` or `--max-duration`
 *   stopped the command, 3 when the invalid runs are above `--max-invalid`, 1 when a pass
 *   bar is not reached, else 0.
 */
export async function suite(
  options: EvaluateOptions & { dryRun?: boolean | undefined },
  project: Project,
): Promise<number> {
  const { dryRun, ...given } = options;
  if (dryRun) return printPlan({ ...given, cwd: project.cwd }, false);
  return (await execute(given, project)).exit;
}
