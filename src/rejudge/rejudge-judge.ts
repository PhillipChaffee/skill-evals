import { isJudged } from "../checks/index.js";
import {
  findBin,
  requireIsolation,
  requireLogins,
} from "../harnesses/index.js";
import type { Located } from "../harnesses/index.js";
import type { Harness } from "../harnesses/shared.js";
import type { JudgeApi } from "../judge/judge-api.js";
import {
  requireJudgeModel,
  requireJudgeWithoutTools,
} from "../judge/judge-config.js";
import { UsageError } from "../scope.js";
import type { Plan } from "./rejudge-plan.js";
import type { Source } from "./rejudge-source.js";

/**
 * Resolves a stored run's own harness as its judge when no `--judge-harness` override is set.
 * @param id - The harness id from the earlier results.
 * @param harnessOf - Looks up the harness adapter by id.
 * @returns The located harness.
 * @throws {UsageError} When the harness is unknown or not installed.
 */
function resolveJudgeHarness(
  id: string,
  harnessOf: (id: string) => Harness,
): Located {
  const harness = harnessOf(id);
  const bin = findBin(harness);
  if (bin === null)
    throw new UsageError(
      `a judged check needs the harness ${harness.id}, which is not installed; pass --judge-harness or --judge-api`,
    );
  return { harness, bin };
}

/**
 * Checks that every resolved harness judge can judge the source under its safety requirements.
 * @param source - The earlier command's results, which name each run's harness.
 * @param plan - What to do with each run.
 * @param judging - Who judges, plus harness lookup.
 * @param judging.judgeApi - API judge when configured, else null.
 * @param judging.judgeModel - Effective judge model override.
 * @param judging.judgeHarness - Named judge harness when selected.
 * @param judging.harnessOf - Resolves a harness id to its adapter.
 * @returns The resolved judge harnesses by id, reused during rescoring.
 * @throws {UsageError} When a required judge is not installed, cannot run under the source's safety requirements,
 *   or needs an explicit model that is not set.
 */
export function requireJudge(
  source: Source,
  plan: Plan,
  judging: {
    judgeApi: JudgeApi | null;
    judgeModel: string | undefined;
    judgeHarness: Located | undefined;
    harnessOf: (id: string) => Harness;
  },
): Map<string, Located> {
  const judges = new Map<string, Located>();
  if (judging.judgeApi !== null) return judges;
  const checkedModels = new Set<string>();
  for (const [index, record] of source.results.records.entries()) {
    const verdict = plan.verdicts[index];
    if (verdict?.kind !== "rescore" || !verdict.caseDef.checks.some(isJudged))
      continue;
    const judgeId = judging.judgeHarness?.harness.id ?? record.harness;
    let judge = judges.get(judgeId);
    if (judge === undefined) {
      judge =
        judging.judgeHarness ??
        resolveJudgeHarness(record.harness, judging.harnessOf);
      judges.set(judgeId, judge);
    }
    const pair = `${judgeId}:${verdict.caseDef.id}`;
    if (!checkedModels.has(pair)) {
      checkedModels.add(pair);
      requireJudgeModel(judgeId, verdict.caseDef, judging.judgeModel);
    }
  }
  const unique = [...judges.values()];
  if (unique.length > 0) {
    if (source.results.meta.isolated)
      requireIsolation(unique, "the judge harness");
    const harnesses = unique.map(({ harness }) => harness);
    requireJudgeWithoutTools(harnesses, null);
    requireLogins(harnesses);
  }
  return judges;
}
