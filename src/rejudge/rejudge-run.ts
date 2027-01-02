import { allChecks } from "../cases/case-checks.js";
import { openCache, scopedCache } from "../cache.js";
import type { Cache } from "../cache.js";
import type { CaseLocations } from "../skill-cases.js";
import type { Case } from "../cases/cases.js";
import { describeCheck, isJudged } from "../checks/index.js";
import type { DecisionService } from "../decision.js";
import { decisionFor } from "../evaluate-setup.js";
import { judgeText } from "../finish.js";
import { HARNESSES } from "../harnesses/index.js";
import type { Located } from "../harnesses/index.js";
import type { Harness } from "../harnesses/shared.js";
import type { JudgeApi } from "../judge/judge-api.js";
import {
  DEFAULT_JUDGE_URL,
  judgeHarnessOf,
  judgeSetup,
} from "../judge/judge-config.js";
import { publicUrl } from "../http.js";
import { QUESTION_CHECKS } from "../question.js";
import { requireJudge } from "./rejudge-judge.js";
import type { Plan } from "./rejudge-plan.js";
import type { Source } from "./rejudge-source.js";
import type { Results } from "../evaluate.js";
import type { RunMeta } from "../meta.js";
import { NO_ARCHIVE, NO_MATCH, rescore } from "../rescore.js";
import type { Config } from "../project.js";
import type { RunRecord } from "../run/run.js";
import type { Judge } from "../run/run-plan.js";
import { UsageError, messageOf } from "../scope.js";
import { formatScore } from "../score/score.js";
import { slotName, stemOf } from "../store.js";
import type { Options } from "../usage.js";

/** What re-scoring made. */
export interface Rescored {
  /** Every run in the order of the earlier results: re-scored, or as it was. */
  records: RunRecord[];
  /** Who scored the judged checks, in words, and its model. */
  judge: {
    label: string;
    model: string | null;
    via: "api" | "harness";
    harness: string | null;
    url?: string;
  };
  /** Whether the skill checks were scored under `--lenient`. */
  lenient: boolean;
  /** One line for each run or check that was not re-scored, and why. */
  notes: string[];
}

/** The options that re-scoring reads, after the config file was applied. */
type Merged = Omit<Config, "cases"> & Omit<Options, "cases"> & CaseLocations;

/** Who scores the judged and decision checks of this command. */
interface Judging {
  judgeApi: JudgeApi | null;
  judgeModel: string | undefined;
  judgeHarness: Located | undefined;
  decision: DecisionService | null;
}

const runName = (record: RunRecord): string =>
  `${record.harness} ${record.caseId} ${record.subject}${String(record.rep)}`;

/**
 * Finds the adapter of a harness that an earlier command ran.
 * @param id - The id that the earlier results name the harness by.
 * @returns The adapter.
 * @throws {UsageError} When this version knows no such harness.
 */
export function harnessOf(id: string): Harness {
  const found = HARNESSES.find((one) => one.id === id);
  if (found === undefined) {
    throw new UsageError(
      `the results name the harness ${id}, which this version does not know`,
    );
  }
  return found;
}

type Recorded = NonNullable<RunMeta["judge"]>;

/**
 * Reads how the earlier command scored its judged checks.
 * @param results - The earlier results.
 * @returns `meta.judge`; for results that lack it, what their `judge` text says.
 */
function recordedJudge(results: Results): Recorded {
  if (results.meta.judge !== undefined) return results.meta.judge;
  const modelOf = (text: string | undefined): string | null =>
    text === undefined || text === "the harness default" ? null : text;
  const api = /^the (\w+) API, model (.*)$/.exec(results.judge);
  if (api !== null) {
    return { via: "api", harness: null, model: modelOf(api[2]) };
  }
  const named = /^(.+), model (.*)$/.exec(results.judge);
  return {
    via: "harness",
    harness:
      named?.[1] === "the harness under test" ? null : (named?.[1] ?? null),
    model: modelOf(named?.[2]),
  };
}

/**
 * Keeps the judge API of the earlier command when this one names none, but lets only the cache answer for it: the
 * judge's key would go to a URL that the results directory names, and that directory may come from someone else.
 * @param judgeApi - The judge API of this command; null for a harness judge, which has no URL.
 * @param recorded - The URL in the earlier results; absent for a harness judge, and in results from before it was kept.
 * @param given - `--judge-url` or the config's `judgeUrl`.
 * @returns The judge API to use.
 */
function atRecordedUrl(
  judgeApi: JudgeApi | null,
  recorded: string | undefined,
  given: string | undefined,
): JudgeApi | null {
  if (judgeApi === null || given !== undefined || recorded === undefined) {
    return judgeApi;
  }
  if (recorded === DEFAULT_JUDGE_URL) return judgeApi;
  return {
    ...judgeApi,
    url: recorded,
    cacheOnly: `the judge cache lacks an answer, and the earlier command asked the judge at ${recorded}: pass --judge-url ${recorded} to send the judge's key there again, or --judge-url ${DEFAULT_JUDGE_URL} to ask the provider`,
  };
}

/**
 * Settles the decision model once, for the request and for the cache key. `rejudge` has no flag for it.
 * @param source - The earlier command's results, which record the decision model.
 * @param options - The options after the config file was applied.
 * @returns The recorded model, else the config's.
 */
const decisionModelOf = (source: Source, options: Merged): string | undefined =>
  source.results.decisionModel ?? options.decisionModel;

const resolveNamedJudge = (
  hasJudged: boolean,
  judging: Config,
): Located | undefined => (hasJudged ? judgeHarnessOf(judging) : undefined);

/**
 * Settles who judges, once the cases that are re-scored are known, before any harness starts. The default is the way
 * the earlier command judged; a flag replaces it, with one warning, because the judge cache answers only the same judge.
 * @param source - The earlier command's results, whose judge and decision model are the defaults.
 * @param cases - The cases that are re-scored.
 * @param options - The options after the config file was applied.
 * @returns The judge API (null for a harness session), the judge's model, the judge harness, and the decision model's
 *   service.
 * @throws {UsageError} When the judge API or the decision model is not set up for a case that needs it.
 */
function judgingOf(source: Source, cases: Case[], options: Merged): Judging {
  const { results } = source;
  const recorded = recordedJudge(results);
  const config: Config = options;
  const judging: Config = { ...config };
  if (results.model !== null) judging.model = results.model;
  const api =
    options.judgeApi ?? (recorded.via === "api" ? "anthropic" : undefined);
  const harness =
    options.judgeHarness ??
    (api === undefined ? (recorded.harness ?? undefined) : undefined);
  delete judging.judgeApi;
  delete judging.judgeHarness;
  if (api !== undefined) judging.judgeApi = api;
  if (harness !== undefined && api === undefined)
    judging.judgeHarness = harness;
  // Naming the harness under test is the default, not a change.
  const underTest =
    results.harnesses.length === 1 ? results.harnesses[0] : undefined;
  const sameWay =
    (api !== undefined ? "api" : "harness") === recorded.via &&
    (api !== undefined ||
      (harness ?? underTest ?? null) ===
        (recorded.harness ?? underTest ?? null));
  const named =
    options.judgeModel ?? (sameWay ? (recorded.model ?? undefined) : undefined);
  if (named !== undefined) judging.judgeModel = named;
  const hasJudged = cases.some((one) => one.checks.some(isJudged));
  if (
    hasJudged &&
    (!sameWay ||
      (options.judgeModel !== undefined &&
        options.judgeModel !== recorded.model))
  ) {
    console.error(
      "skill-evals: warning: the judge differs from the one the earlier command used, so its cached answers may not apply",
    );
  }
  const { judgeApi, judgeModel } = judgeSetup(cases, judging);
  const deciding: Config = { ...config };
  const decided = decisionModelOf(source, options);
  if (decided !== undefined) deciding.decisionModel = decided;
  return {
    judgeApi: atRecordedUrl(judgeApi, recorded.url, options.judgeUrl),
    judgeModel,
    judgeHarness: resolveNamedJudge(hasJudged, judging),
    decision: decisionFor(cases, deciding),
  };
}

/**
 * Settles whether skill checks keep the 0.0.1 rule.
 * @param source - The earlier command's results, which record whether it ran with `--lenient`.
 * @param options - The options after the config file was applied.
 * @returns `--lenient` when given, else what the earlier command used.
 */
const lenientOf = (source: Source, options: Merged): boolean =>
  options.lenient ?? source.results.meta.lenient ?? false;

/**
 * Scores one stored run again.
 * @param run - The run, its case now, and the judge cache slot of the run.
 * @param run.record - The stored run.
 * @param run.caseDef - The case as it is now.
 * @param run.cache - The judge cache, limited to the run's slot.
 * @param how - How the command judges, and where the files are.
 * @param how.judging - Who judges.
 * @param how.judges - Pre-resolved judge harness binaries keyed by harness id.
 * @param how.source - The earlier command's directory and results.
 * @param how.options - The options after the config file was applied.
 * @param how.onRejected - Told why a provider rejects every request.
 * @returns The new record.
 * @throws {UsageError} When the run's files are not usable.
 */
function rescoreOne(
  run: { record: RunRecord; caseDef: Case; cache: Cache },
  how: {
    judging: Judging;
    judges: Map<string, Located>;
    source: Source;
    options: Merged;
    onRejected: (reason: string) => void;
  },
): Promise<RunRecord> {
  const { judging } = how;
  const harness = harnessOf(run.record.harness);
  const located = judging.judgeHarness ??
    how.judges.get(harness.id) ?? { harness, bin: "" };
  const judge: Judge = { ...located, model: judging.judgeModel };
  return rescore(run.record, run.caseDef, {
    outDir: how.source.dir,
    lenient: lenientOf(how.source, how.options),
    scoring: {
      harness,
      judge,
      judgeApi: judging.judgeApi ?? undefined,
      decision: judging.decision,
      decisionModel: decisionModelOf(how.source, how.options),
      isolated: how.source.results.meta.isolated,
      pass: how.options.env,
      cache: run.cache,
      onRejected: how.onRejected,
    },
  });
}

/**
 * Scores one run again, and keeps it as it was when its files are not usable.
 * @param run - The run, its case now, and its judge cache slot.
 * @param run.record - The stored run.
 * @param run.caseDef - The case as it is now.
 * @param run.cache - The judge cache, limited to the run's slot.
 * @param how - How the command judges, and where the files are.
 * @param how.judging - Who judges.
 * @param how.judges - Pre-resolved judge harness binaries keyed by harness id.
 * @param how.source - The earlier command's directory and results.
 * @param how.options - The options after the config file was applied.
 * @param how.onRejected - Told why a provider rejects every request.
 * @returns The record to keep and what was not re-scored in it.
 */
async function rescoreKept(
  run: { record: RunRecord; caseDef: Case; cache: Cache },
  how: {
    judging: Judging;
    judges: Map<string, Located>;
    source: Source;
    options: Merged;
    onRejected: (reason: string) => void;
  },
): Promise<{ record: RunRecord; notes: string[] }> {
  const name = runName(run.record);
  const omitted = run.record.workspaceArchive?.omitted?.length ?? 0;
  if (omitted > 0) {
    console.error(
      `skill-evals: warning: ${name}: the archive omitted ${String(omitted)} files matching login contents`,
    );
  }
  try {
    const again = await rescoreOne(run, how);
    console.error(`${name}: score ${formatScore(again.score)} (re-scored)`);
    const unscored = again.checks.filter(
      (check) => check.reason === NO_ARCHIVE || check.reason === NO_MATCH,
    );
    return {
      record: again,
      notes: unscored.map(
        (check) => `${name}: ${describeCheck(check)}: ${String(check.reason)}`,
      ),
    };
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    return {
      record: run.record,
      notes: [`${name}: not re-scored: ${messageOf(error)}`],
    };
  }
}

/**
 * Tells whether a stored run cannot answer the question checks that its case now has.
 * @param record - The stored run; a run recorded before the question kind has no `askedUser`.
 * @param caseDef - The case as it is now.
 * @returns True for such a run, when the case has an `asked_user` or `ended_awaiting_user` check.
 */
const recordedBeforeQuestions = (record: RunRecord, caseDef: Case): boolean =>
  record.askedUser === undefined &&
  allChecks(caseDef).some((check) => QUESTION_CHECKS.has(check.type));

/**
 * Says who scored the judged checks of the new results.
 * @param source - The earlier command's results.
 * @param cases - The cases that are re-scored.
 * @param judging - Who judges now.
 * @returns The judge of this command; the earlier command's when no case that was re-scored has a judge check.
 */
function judgeNow(
  source: Source,
  cases: Case[],
  judging: Judging,
): Rescored["judge"] {
  const { judgeApi, judgeHarness, judgeModel } = judging;
  if (!cases.some((one) => one.checks.some(isJudged))) {
    return { label: source.results.judge, ...recordedJudge(source.results) };
  }
  return {
    label: judgeText({ judgeApi, judgeHarness, judgeModel }),
    model: judgeModel ?? null,
    via: judgeApi ? "api" : "harness",
    harness: judgeHarness?.harness.id ?? null,
    ...(judgeApi ? { url: publicUrl(judgeApi.url) } : {}),
  };
}

/**
 * Ends the command once a provider rejects every request, since no run that is left could be scored either.
 * @param rejected - Why; null while none does.
 * @throws {UsageError} With the reason.
 */
function requireAccepted(rejected: string | null): void {
  if (rejected === null) return;
  throw new UsageError(
    `no run can be scored, so no result was written: ${rejected}`,
  );
}

/**
 * Re-scores every run that the plan says to re-score, one after the other. No harness of the agent is started; a judge
 * harness starts only for a judged check whose answer the cache does not hold.
 * @param source - The earlier command's directory and results.
 * @param plan - What to do with each run.
 * @param options - The options after the config file was applied.
 * @returns The records, who judged, and what was not re-scored.
 * @throws {UsageError} When a judged check needs a judge harness that is not installed, the judge API or the decision
 *   model is not set up, or one of them rejects a request that it would reject for every run.
 */
export async function rescoreAll(
  source: Source,
  plan: Plan,
  options: Merged,
): Promise<Rescored> {
  const cases = [...plan.live.values()];
  const judging = judgingOf(source, cases, options);
  const judges = requireJudge(source, plan, { ...judging, harnessOf });
  const cache = openCache(source.dir, true);
  const records: RunRecord[] = [];
  const notes: string[] = [];
  const keyless = new Set<string>();
  let warnedQuestion = false;
  let rejected: string | null = null;
  const onRejected = (reason: string): void => {
    rejected ??= reason;
  };
  for (const [index, record] of source.results.records.entries()) {
    const verdict = plan.verdicts[index];
    if (verdict?.kind !== "rescore") {
      records.push(record);
      if (verdict?.note) notes.push(`${runName(record)}: ${verdict.note}`);
      continue;
    }
    const key = source.keys.get(stemOf(record)) ?? "";
    if (key === "" && keyless.size === 0) {
      keyless.add(record.caseId);
      console.error(
        "skill-evals: warning: a run has no key in results.jsonl, so its judge answers are cached apart from the earlier command's",
      );
    }
    if (!warnedQuestion && recordedBeforeQuestions(record, verdict.caseDef)) {
      warnedQuestion = true;
      console.error(
        "skill-evals: warning: a run was recorded before the question kind, so its asked_user and ended_awaiting_user checks are not re-scored",
      );
    }
    const slot = scopedCache(cache, slotName(key, record.subject));
    const done = await rescoreKept(
      { record, caseDef: verdict.caseDef, cache: slot },
      { judging, judges, source, options, onRejected },
    );
    requireAccepted(rejected);
    records.push(done.record);
    notes.push(...done.notes);
  }
  return {
    records,
    notes,
    lenient: lenientOf(source, options),
    judge: judgeNow(source, cases, judging),
  };
}
