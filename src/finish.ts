import { metaOf } from "./cases/case-meta.js";
import { missedBars } from "./missed-bars.js";
import { comparisonsOf, deltaFields } from "./finish-delta.js";
import type { DeltaSetup } from "./evaluate-setup.js";
import type { Case } from "./cases/cases.js";
import fs from "node:fs";
import path from "node:path";
import type { Evaluation, Results } from "./evaluate.js";
import type { ExitCode } from "./exit-codes.js";
import { EXIT, exitCodeOf } from "./exit-codes.js";
import { FORMATS, MARKDOWN_FILE } from "./report/formats.js";
import type { Located } from "./harnesses/index.js";
import type { JudgeApi } from "./judge/judge-api.js";
import { DEFAULT_JUDGE_URL } from "./judge/judge-config.js";
import { publicUrl } from "./http.js";
import type { RunMeta } from "./meta.js";
import { harnessVersions, runMetaOf } from "./meta.js";
import { NOISE_FILE } from "./noise.js";
import { notRunOf, plannedRuns } from "./not-run.js";
import type { Context } from "./prepare.js";
import { isJudged } from "./checks/index.js";
import { runName } from "./run-id.js";
import type { RunRecord } from "./run/run.js";
import { invalidReason, modesOf } from "./run/run.js";
import type { StopReason } from "./gate.js";
import { UsageError, onInterrupt } from "./scope.js";
import { commonSet, scoreSuites } from "./score/score.js";
import type { Store } from "./store.js";
import type { Subject, SubjectSummary } from "./subject/subject.js";
import { changedAtSource } from "./subject/subject.js";
import type { Summary } from "./summary.js";
import { summaryOf } from "./summary.js";
import type { Partition } from "./applicability.js";
import { writeRedacted } from "./private-files.js";
import { redactMeta, redactRecord } from "./redact-record.js";

/** What a finished evaluation is summed up from. */
export interface Finished {
  subjects: SubjectSummary[];
  selection: { chosen: { harness: { id: string } }[]; reason: string };
  judgeHarness: Located | undefined;
  judgeModel: string | undefined;
  judgeApi: JudgeApi | null;
  decisionModel: string | undefined;
  model: string | undefined;
  minScore: number | undefined;
  /** The delta bar, the seed of the bootstrap, and the noise file. */
  delta: DeltaSetup;
  reps: number;
  cases: Case[];
  parts: Partition;
  meta: RunMeta;
  maxInvalid: number;
  records: RunRecord[];
  sourceChanged: string[];
  partial: Results["partial"];
  /** The label the pass bars apply to; absent: the last subject. */
  barSubject?: string;
  /** Who scored the judged checks, in words; absent: `judgeText` says it from the judge fields. */
  judgeLabel?: string;
}

/**
 * Takes the part of a subject that goes into `results.json`.
 * @param subject - A resolved subject.
 * @returns Its label, spec, kind, directory, skills and commit, its agents and hooks when they are known, and its
 *   options when it has any.
 */
const summaryOfSubject = (subject: SubjectSummary): SubjectSummary => ({
  label: subject.label,
  spec: subject.spec,
  kind: subject.kind,
  dir: subject.dir,
  skills: subject.skills,
  ...(subject.agents && { agents: subject.agents }),
  ...(subject.hooks && { hooks: subject.hooks }),
  commit: subject.commit,
  // Only a subject with options has the key, so that the results of any other subject stay what they were.
  ...(subject.options ? { options: subject.options } : {}),
});

/**
 * Lists the runs that do not count.
 * @param records - The finished runs.
 * @returns One line for each invalid run: the run, and why.
 */
const invalidList = (records: RunRecord[]): string[] =>
  records.flatMap((record) => {
    const reason = invalidReason(record);
    return reason === null ? [] : [`${runName(record)}: ${reason}`];
  });

/**
 * Lists the ids of the cases that apply to each harness.
 * @param parts - What `partitionApplicable` returned.
 * @returns For each harness id, the ids of the cases it ran.
 */
const applicableIds = (parts: Partition): Record<string, string[]> =>
  Object.fromEntries(
    Object.entries(parts.ran).map(([id, ran]) => [id, ran.map((c) => c.id)]),
  );

/**
 * Says in words who scores the judged checks.
 * @param finished - The runs and what they were made with.
 * @returns The harness or API, its host when it is not the provider's own, and its model.
 */
export function judgeText(
  finished: Pick<Finished, "judgeApi" | "judgeHarness" | "judgeModel">,
): string {
  const host = finished.judgeApi && new URL(finished.judgeApi.url).host;
  const elsewhere =
    host === null || host === new URL(DEFAULT_JUDGE_URL).host
      ? ""
      : ` at ${host}`;
  const who = finished.judgeApi
    ? `the ${finished.judgeApi.kind} API${elsewhere}`
    : (finished.judgeHarness?.harness.id ?? "the harness under test");
  return `${who}, model ${finished.judgeModel ?? "the harness default"}`;
}

/**
 * Gathers what the results keep of each case besides its checks.
 * @param cases - The cases of the command.
 * @returns The metadata by case id.
 */
const caseMetaOf = (cases: Case[]): Results["caseMeta"] =>
  Object.fromEntries(cases.map((one) => [one.id, redactMeta(metaOf(one))]));

/**
 * Scores the runs and sums up what ran.
 * @param finished - The runs and what they were made with.
 * @returns What goes into `results.json`, with the login values taken out of its free text. The pass bars apply to the last subject, or to `barSubject`.
 */
export function summarize(finished: Finished): Results {
  const { subjects, selection, model, cases, parts } = finished;
  // First, so that every file and report of the command is put together from redacted records.
  const records = finished.records.map(redactRecord);
  const labels = subjects.map(({ label }) => label);
  const harnesses = selection.chosen.map(({ harness }) => harness.id);
  const applicable = applicableIds(parts);
  const { reps } = finished;
  const scored = { harnesses, cases, records, labels, applicable, reps };
  const suites = scoreSuites(scored);
  const comparisons = comparisonsOf(finished, harnesses);
  const barSubject = finished.barSubject ?? labels.at(-1) ?? "subject";
  const fields = deltaFields(finished.delta, comparisons, barSubject);
  const minScore = finished.minScore ?? null;
  return {
    schemaVersion: 1,
    meta: finished.meta,
    minScore,
    ...fields,
    maxInvalid: finished.maxInvalid,
    subjects: subjects.map(summaryOfSubject),
    harnesses,
    harnessReason: selection.reason,
    model: model ?? null,
    judge: finished.judgeLabel ?? judgeText(finished),
    decisionModel: finished.decisionModel ?? null,
    reps: finished.reps,
    caseMeta: caseMetaOf(cases),
    suites,
    belowBar: missedBars({ suites, minScore, ...fields }).map(
      ({ harness, message }) => `${harness}: ${message}`,
    ),
    notApplicable: parts.notApplicable,
    skippedChecks: parts.skippedChecks,
    commonSet: commonSet(scored),
    invalid: invalidList(records),
    sourceChanged: finished.sourceChanged,
    partial: finished.partial,
    notRun: notRunOf(
      plannedRuns({
        harnesses,
        applied: parts.ran,
        reps: finished.reps,
        labels,
      }),
      records,
    ),
    records,
  };
}

/**
 * Lists the harnesses that a command will start.
 * @param context - What `prepare` settled.
 * @returns The chosen harnesses that have cases, and the judge's when a session of it judges.
 */
export function startedBy(context: Context): Located[] {
  const judged = context.cases.some((one) => one.checks.some(isJudged));
  const { judgeHarness } = context;
  return [
    ...context.selection.chosen.filter(
      ({ harness }) => (context.parts.ran[harness.id]?.length ?? 0) > 0,
    ),
    ...(judged && !context.judgeApi && judgeHarness ? [judgeHarness] : []),
  ];
}

/**
 * Gathers what a command records about how its runs are made.
 * @param context - What `prepare` settled.
 * @param subjects - The resolved subjects.
 * @param versions - The version of each harness, by id.
 * @returns The `meta` of `results.json`.
 */
export const metaWith = (
  context: Context,
  subjects: Subject[],
  versions: RunMeta["harnessVersions"],
): RunMeta =>
  runMetaOf({
    versions,
    models: {
      agent: context.model,
      judge: context.judgeModel,
      decision: context.decisionModel,
    },
    subjects,
    applied: context.parts.ran,
    isolated: modesOf(context.options).isolated,
    lenient: modesOf(context.options).lenient,
    historyMode: context.historyMode,
    sandbox: context.sandbox,
    judge: {
      via: context.judgeApi ? "api" : "harness",
      harness: context.judgeApi
        ? null
        : (context.judgeHarness?.harness.id ?? null),
      model: context.judgeModel ?? null,
      ...(context.judgeApi ? { url: publicUrl(context.judgeApi.url) } : {}),
    },
  });

/**
 * Gathers what a command records about how its runs are made. It asks each harness that will start for its version, all
 * at once, and waits for the answers.
 * @param context - What `prepare` settled.
 * @param subjects - The resolved subjects.
 * @returns The `meta` of `results.json`.
 */
export const metaOfCommand = async (
  context: Context,
  subjects: Subject[],
): Promise<RunMeta> =>
  metaWith(context, subjects, await harnessVersions(startedBy(context)));

/**
 * Writes the last `results.json` and `summary.json` of a command.
 * @param store - Where they go.
 * @param results - What to write.
 * @param maxInvalid - `--max-invalid`, which the summary's exit code depends on.
 * @returns The results that were written.
 */
export function writeLast(
  store: Store,
  results: Results,
  maxInvalid: number,
): Results {
  store.finish(results, summaryOf(results, exitCodeOf(results, maxInvalid)));
  return results;
}

/**
 * Writes the last `results.json` of a command that ran its runs, then lets the caller write its reports, then writes
 * `summary.json`, so that a report that cannot be written is an error that the summary says. A signal before the end
 * still leaves the files saying "interrupted", not "running".
 * @param store - Where the results go.
 * @param finished - What the results are summed up from, besides the records.
 * @param ran - What `runAll` returned, and what to do once `results.json` is written.
 * @param ran.records - The finished runs.
 * @param ran.stopped - Why the command stopped early, or null.
 * @param ran.after - Called with the results and the exit code once `results.json` is written; it writes the reports.
 *   When it throws, both files are written again saying "error" and the error goes on.
 * @returns The results that were written.
 */
export function finalWrite(
  store: Store,
  finished: Omit<
    Finished,
    "records" | "sourceChanged" | "partial" | "subjects"
  > & { subjects: Subject[] },
  ran: {
    records: RunRecord[];
    stopped: StopReason | "rejected" | null;
    after: (results: Results, exit: ExitCode) => void;
  },
): Results {
  const { records, stopped, after } = ran;
  const off = onInterrupt(() => {
    writeLast(
      store,
      summarize({
        ...finished,
        records,
        sourceChanged: [],
        partial: { reason: "interrupted" },
      }),
      finished.maxInvalid,
    );
  });
  try {
    const results = summarize({
      ...finished,
      records,
      sourceChanged: changedAtSource(finished.subjects),
      partial: stopped === null ? null : { reason: stopped },
    });
    store.flush(results);
    const exit = exitCodeOf(results, finished.maxInvalid);
    try {
      after(results, exit);
    } catch (error) {
      const failed = { ...results, partial: { reason: "error" as const } };
      writeLast(store, failed, finished.maxInvalid);
      throw error;
    }
    store.writeSummary(summaryOf(results, exit));
    return results;
  } finally {
    off();
  }
}

/**
 * Removes the `summary.json` and the reports that an earlier command left in the output directory, so that none of
 * them is taken for this command's.
 * @param outDir - The output directory.
 */
export function clearStale(outDir: string): void {
  for (const file of [
    "summary.json",
    NOISE_FILE,
    MARKDOWN_FILE,
    ...Object.values(FORMATS),
  ]) {
    if (file !== null) fs.rmSync(path.join(outDir, file), { force: true });
  }
}

/**
 * Leaves a summary for a command that failed before it could write one: exit 5, no suites. A command that stopped on a
 * usage error, or already wrote its summary, is left alone.
 * @param outDir - The output directory.
 * @param error - What the command threw.
 */
export function noteFailure(outDir: string, error: unknown): void {
  const file = path.join(outDir, "summary.json");
  if (error instanceof UsageError || fs.existsSync(file)) return;
  const summary: Summary = {
    schemaVersion: 1,
    exit: EXIT.error,
    suites: [],
    belowBar: [],
    invalid: 0,
    notApplicable: 0,
    partial: "error",
    costUsd: null,
    durationMs: 0,
  };
  try {
    writeRedacted(file, JSON.stringify(summary, null, "\t"));
  } catch {
    // The directory cannot be written: the error that is thrown says so.
  }
}

/**
 * Makes what `evaluate` returns from the results.
 * @param results - What was written to `results.json`.
 * @param context - What `prepare` settled.
 * @param where - The output directory, and the exit code from `exitCodeOf`.
 * @param where.outDir - Where the files of the command are.
 * @param where.exit - The code the command exits with.
 * @returns What `evaluate` returns: the results, the exit code, the cases and where they ran.
 */
export const evaluationOf = (
  results: Results,
  context: Context,
  where: { outDir: string; exit: ExitCode },
): Evaluation => ({
  ...results,
  exit: where.exit,
  cases: context.cases,
  applied: context.parts.ran,
  outDir: where.outDir,
});
