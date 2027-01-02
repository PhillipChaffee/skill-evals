import type { Case } from "./cases/cases.js";
import { isDecision, isJudged } from "./checks/index.js";
import type { Limits } from "./gate.js";
import type { Located } from "./harnesses/index.js";
import type { JudgeApi } from "./judge/judge-api.js";
import type { Config } from "./project.js";
import { UsageError } from "./scope.js";

const MS_PER_MINUTE = 60_000;

/** What `maxCost` needs to know of the command. */
export interface Spending {
  /** The harnesses under test. */
  chosen: Located[];
  /** The harness that scores judged checks; undefined when each harness judges for itself. */
  judgeHarness: Located | undefined;
  /** The judge API; null when the judge is a harness session, or no case has a judge check. */
  judgeApi: JudgeApi | null;
  /** The selected cases. */
  cases: Case[];
}

/** A part of a command that spends money and does not say how much. */
interface Uncounted {
  /** What it is, in a few words. */
  part: string;
  /** Why `maxCost` cannot be used with it, and what to do. */
  problem: string;
}

/**
 * Finds a part of a command that reports no cost, so that `maxCost` cannot count all of it.
 * @param spending - The harnesses, the judge path and the cases.
 * @returns A harness that reports none; the judge, when it is the API or such a harness; or the decision checks, which
 *   report none. Null when every part reports its cost.
 */
export function uncounted(spending: Spending): Uncounted | null {
  const { chosen, judgeHarness, judgeApi, cases } = spending;
  const blind = chosen.filter(({ harness }) => !harness.reportsCost);
  if (blind.length > 0) {
    const names = blind.map(({ harness }) => harness.id).join(", ");
    return {
      part: names,
      problem: `maxCost needs every harness to report its cost, and ${names} does not: leave out --max-cost, or choose other harnesses`,
    };
  }
  const judging = cases.some((one) => one.checks.some(isJudged));
  const judges = judgeHarness ? [judgeHarness] : chosen;
  if (judgeApi !== null) {
    return {
      part: "the judge API",
      problem:
        "maxCost cannot count the judge API, which reports no cost: leave out --max-cost, or judge with a harness",
    };
  }
  const unjudged = judges.find(({ harness }) => !harness.reportsCost);
  if (judging && unjudged) {
    return {
      part: `the judge (${unjudged.harness.id})`,
      problem: `maxCost cannot count the judge: ${unjudged.harness.id} reports no cost`,
    };
  }
  if (cases.some((one) => one.checks.some(isDecision))) {
    return {
      part: "the decision model",
      problem:
        "maxCost cannot count decision checks, which report no cost: leave out --max-cost, or select no decision case",
    };
  }
  return null;
}

/**
 * The default reps are as few as a verdict needs, so one run lost to a rate limit would cost the case and the suite
 * their verdict.
 */
export const DEFAULT_RETRIES = 2;

/**
 * Reads the retries and the cost and time limits of a command.
 * @param options - The options after the config file was applied.
 * @param spending - The harnesses, the judge path and the cases, which `maxCost` needs to count.
 * @returns The limits; `retries` is 2 when it is not set, and a limit that is not set is undefined.
 * @throws {UsageError} When `maxCost` is set and part of the command reports no cost.
 */
export function requireLimits(options: Config, spending: Spending): Limits {
  const { retries = DEFAULT_RETRIES, maxCost, maxDuration: minutes } = options;
  const blind = maxCost === undefined ? null : uncounted(spending);
  if (blind !== null) throw new UsageError(blind.problem);
  return {
    retries,
    maxCost,
    maxDurationMs: minutes === undefined ? undefined : minutes * MS_PER_MINUTE,
  };
}
