import type { InputFile } from "../cases/case-inputs.js";
import { valueOf } from "../checks/defaults.js";
import type { Scale } from "../checks/judge-fields.js";
import type { DecisionCheck, JudgedCheck, Outcome } from "../checks/index.js";
import type {
  DecisionCall,
  DecisionModel,
  DecisionResult,
} from "../decision.js";
import { decide } from "../decision.js";
import type { Cache } from "../cache.js";
import { cacheKey, memoOf } from "../cache.js";
import { judge } from "../judge/judge.js";
import type { Attachment } from "../judge/judge-api.js";
import { imagesOf } from "../judge/judge-images.js";
import type { Left, Seen } from "../judge/judge-render.js";
import { globsOf, materialFor } from "../judge/judge-render.js";
import type { CheckResult, Usage } from "../run/run-plan.js";

/** What a model scores a run from. */
interface Material {
  /** The prompt the agent got. */
  task: string;
  outcome: Outcome;
  /** The case's input files; absent when it has none. */
  inputs?: readonly InputFile[] | undefined;
}

/**
 * Picks what a check may be shown of a run.
 * @param run - What a model scores the run from.
 * @returns The run's events, its workspace and changes, and where its input files went.
 */
const leftBy = (run: Material): Left => ({
  ...run.outcome,
  inputs: (run.inputs ?? []).map((input) => input.path),
});

// The most images sent for a check that names no files: a run may write hundreds, and a request takes only so many.
const MAX_CHANGED_IMAGES = 20;

/** How the judge is reached. */
export interface Via {
  /** Whether image files go with the prompt (the API path); otherwise they are named and not shown. */
  images: boolean;
  /** What the judge has answered before; none for no cache. */
  cache: Cache | null;
  /** The judge's model, for the cache key; empty when the harness picks. */
  model: string;
  /** The judge harness's id, or "api", for the cache key. */
  path: string;
}

/**
 * Tells whether a check shows the model only the final answer, which is what a request without `seen` shows.
 * @param check - The first check of a request.
 * @returns True for no `sees` and for `["final"]`, so the two spellings of one request share a cache key.
 */
const seesOnlyFinal = (check: DecisionCheck): boolean =>
  (check.sees ?? ["final"]).every((one) => one === "final");

/**
 * Names one request to the decision model in the cache.
 * @param run - What the model scores a run from, and its id.
 * @param run.task - The prompt the agent got.
 * @param run.outcome - What the run left behind.
 * @param run.modelId - The id of the model that is asked.
 * @param group - The checks that the request carries.
 * @param seen - What the request shows besides the task and the final answer; null for nothing more.
 * @returns The cache key.
 */
function decisionKey(
  run: Material & { modelId?: string | undefined },
  group: DecisionCheck[],
  seen: Seen | null,
): string {
  return cacheKey({
    prompt: JSON.stringify([
      run.task,
      run.outcome.finalText,
      seen,
      group.map((one) => [one.question, one.expect, one.options]),
    ]),
    attachments: [],
    model: run.modelId ?? "",
    scale: "0-1",
    vote: 0,
    via: "decision",
  });
}

/**
 * Finds what the cache holds for one request to the decision model.
 * @param run - What the model scores a run from, its id, and the cache.
 * @param group - The checks that the request carries.
 * @returns The request's cache key, and the stored results; none when the cache does not hold it.
 */
function storedDecision(
  run: Material & {
    cache?: Cache | null | undefined;
    modelId?: string | undefined;
  },
  group: DecisionCheck[],
): { key: string; hit: DecisionResult[] | undefined } {
  const [first] = group;
  const final = first === undefined || seesOnlyFinal(first);
  const key = decisionKey(
    run,
    group,
    first && !final ? materialFor(first, leftBy(run)) : null,
  );
  // Earlier versions stored a request whose first check spelled `sees: ["final"]` under that spelling, and the case
  // may have dropped the spelling since.
  const spelled =
    first && final
      ? decisionKey(run, group, materialFor(first, leftBy(run)))
      : null;
  const stored =
    run.cache?.get(key) ??
    (spelled === null ? undefined : run.cache?.get(spelled));
  return { key, hit: stored?.decision };
}

/**
 * Sends the decision checks of a case to the decision model: one request for each distinct thing to see, so a check
 * that sees only the final answer never gets the transcript another check asked for.
 * @param run - The decision model and what to decide about.
 * @param run.model - The decision model.
 * @param checks - The case's decision checks.
 * @returns Each check's result, and every request's cost.
 */
export async function decideAll(
  run: Material & {
    model: DecisionModel;
    /** What decision answers are kept in, by slot; none for no cache. */
    cache?: Cache | null | undefined;
    /** The decision model's id, for the cache key. */
    modelId?: string | undefined;
  },
  checks: DecisionCheck[],
): Promise<{
  results: Map<DecisionCheck, DecisionResult>;
  calls: DecisionCall[];
}> {
  const results = new Map<DecisionCheck, DecisionResult>();
  const calls: DecisionCall[] = [];
  const groups = new Map<string, DecisionCheck[]>();
  for (const check of checks) {
    // No `sees` and `["final"]` see the same thing, so they share a request.
    const key = JSON.stringify([
      valueOf(check, "sees"),
      check.files,
      check.maxChars,
    ]);
    groups.set(key, [...(groups.get(key) ?? []), check]);
  }
  for (const group of groups.values()) {
    const [first] = group;
    const { key, hit } = storedDecision(run, group);
    if (hit?.length === group.length) {
      for (const [at, check] of group.entries()) {
        results.set(check, hit[at] as DecisionResult);
      }
      continue;
    }
    const decided = await decide(run.model, {
      task: run.task,
      answer: run.outcome.finalText,
      checks: group,
      ...(first?.sees === undefined
        ? {}
        : { seen: materialFor(first, leftBy(run)) }),
    });
    calls.push(...decided.calls);
    if (decided.results.every((one) => one.score !== null)) {
      run.cache?.set(key, { decision: decided.results });
    }
    for (const [at, check] of group.entries()) {
      results.set(check, decided.results[at] as DecisionResult);
    }
  }
  return { results, calls };
}

/**
 * Scores one judge check.
 * @param ask - Sends a prompt to the judge.
 * @param run - The prompt the agent got, what the run left behind, and how the judge is reached.
 * @param check - The judge check.
 * @returns The check with its score, reason and, when it had several votes, each ballot; every reply it took; and how
 *   many votes the cache answered.
 */
export async function judgedResult<
  Reply extends Usage & { finalText: string; error: string | null },
>(
  ask: (prompt: string, attachments: Attachment[]) => Promise<Reply>,
  run: Material & Via,
  check: JudgedCheck,
): Promise<{ result: CheckResult; replies: Reply[]; hits: number }> {
  const attachments =
    run.images && check.sees?.includes("files")
      ? imagesOf(
          globsOf(check.files, leftBy(run)),
          run.outcome.workspace,
        ).slice(0, check.files === undefined ? MAX_CHANGED_IMAGES : undefined)
      : [];
  const scale = valueOf(check, "scale") as Scale;
  const memo = run.cache
    ? memoOf(run.cache, {
        model: run.model,
        via: run.path,
        attachments,
        scale,
      })
    : undefined;
  const verdict = await judge<Reply>(
    ask,
    {
      task: run.task,
      answer: run.outcome.finalText,
      rubric: check.rubric,
      ...(check.scale === undefined ? {} : { scale: check.scale }),
      ...(check.votes === undefined ? {} : { votes: check.votes }),
      ...(check.sees === undefined
        ? {}
        : { seen: materialFor(check, leftBy(run), attachments) }),
      attachments,
    },
    memo,
  );
  return {
    replies: verdict.replies,
    hits: verdict.hits ?? 0,
    result: {
      ...check,
      score: verdict.score,
      reason: verdict.reason,
      ...(verdict.ballots ? { ballots: verdict.ballots } : {}),
    },
  };
}
