import type { Case } from "../cases/cases.js";
import type { Harness } from "../harnesses/shared.js";
import type { Located } from "../harnesses/index.js";
import { selectHarnesses } from "../harnesses/index.js";
import { judgeModelOf } from "./judge-warning.js";
import { isJudged } from "../checks/index.js";
import type { JudgeApi } from "./judge-api.js";
import type { Config } from "../project.js";
import { MS_PER_SECOND, requireSeconds } from "../seconds.js";
import { UsageError } from "../scope.js";

const DEFAULT_URL = "https://api.anthropic.com";
const DEFAULT_KEY_VAR = "ANTHROPIC_API_KEY";
const DEFAULT_TIMEOUT_SECONDS = 120;

/**
 * Sets up the judge API when the command uses it, before any harness starts.
 * @param cases - The cases of the suite.
 * @param options - The options after the config file was applied.
 * @param model - The judge's model, which `judgeModel` or the API's default gave.
 * @returns The API, or null when `judgeApi` is not set or no case has a judge check.
 * @throws {UsageError} When `judgeApi` is not "anthropic", `judgeTimeout` is not a positive integer of seconds, or a
 *   case has a judge check and the key variable is not set.
 */
function judgeApiFor(
  cases: Case[],
  options: Config & { judgeHarness?: string | undefined },
  model: string,
): JudgeApi | null {
  const {
    judgeApi: kind,
    judgeTimeout: seconds = DEFAULT_TIMEOUT_SECONDS,
    judgeKeyVar: keyVar = DEFAULT_KEY_VAR,
  } = options;
  if (kind === undefined) return null;
  if (kind !== "anthropic") {
    throw new UsageError(`judgeApi must be "anthropic", got "${kind}"`);
  }
  requireSeconds("judgeTimeout", seconds);
  if (options.judgeHarness) {
    console.error(
      "skill-evals: warning: --judge-harness is ignored, because judgeApi is set",
    );
  }
  if (!cases.some((one) => one.checks.some(isJudged))) return null;
  if (!process.env[keyVar]) {
    throw new UsageError(
      `a case has a judge check, but the judge API key is not set: set ${keyVar}`,
    );
  }
  const url = options.judgeUrl ?? DEFAULT_URL;
  if (!URL.canParse(url)) {
    throw new UsageError(`the judge URL is not a URL: ${url}`);
  }
  return {
    kind,
    url,
    model,
    keyVar,
    timeoutMs: seconds * MS_PER_SECOND,
    fallbacks: options.judgeFallbacks ?? true,
    env: process.env,
  };
}

/**
 * Picks the harness that judges.
 * @param options - The options after the config file was applied.
 * @param options.judgeHarness - The harness the user named, if any.
 * @param options.judgeApi - Set when the judge asks an API.
 * @returns The harness `judgeHarness` names; none when it is not set, and none under `judgeApi`, which ignores it.
 * @throws {UsageError} When the name is not a harness.
 */
export function judgeHarnessOf(options: {
  judgeHarness?: string | undefined;
  judgeApi?: string | undefined;
}): Located | undefined {
  return options.judgeHarness && options.judgeApi === undefined
    ? selectHarnesses(options.judgeHarness).chosen[0]
    : undefined;
}

/**
 * Settles the judge's model and API, once the cases are known.
 * @param cases - The cases of the suite.
 * @param options - The options after the config file was applied.
 * @returns The judge API (null for a harness session) and the judge's model.
 */
export function judgeSetup(
  cases: Case[],
  options: Config & {
    judgeHarness?: string | undefined;
    model?: string | undefined;
  },
): { judgeApi: JudgeApi | null; judgeModel: string | undefined } {
  const judgeModel = judgeModelOf(options, cases);
  return {
    judgeApi: judgeApiFor(cases, options, judgeModel ?? ""),
    judgeModel,
  };
}

/**
 * Refuses a judge that keeps its tools, since it reads text that the agent wrote, unless something else confines it.
 * @param judges - The harnesses that would judge.
 * @param sandboxed - Whether the judge process runs in the OS sandbox; null for a command that has no `--sandbox`.
 * @throws {UsageError} When a judge harness cannot be started with no tools and the judge is not sandboxed. The
 *   message names the harness and the ways out: `--sandbox` and `--judge-api`.
 */
export function requireJudgeWithoutTools(
  judges: Harness[],
  sandboxed: boolean | null,
): void {
  const keeps = judges.find((harness) => harness.noTools !== true);
  if (keeps === undefined || sandboxed === true) return;
  throw new UsageError(
    `the judge harness ${keeps.id} cannot be started with no tools, so the judge, which reads text the agent wrote, would keep its tools: ${sandboxed === false ? "use --sandbox, or " : "use "}--judge-api to ask the judge over the API${sandboxed === false ? "" : " (this command has no --sandbox)"}`,
  );
}

/**
 * Refuses a command whose judged checks would be answered by a judge harness that keeps its tools, unless the judge is
 * sandboxed or asked over the API. A suite with no `judge` check is never refused: a `decision` check makes no
 * harness call.
 * @param run - What the command settled.
 * @param run.cases - The selected cases.
 * @param run.chosen - The harnesses under test, each of which judges for itself when no judge harness is named.
 * @param run.judgeHarness - The judge harness that was named; undefined when each harness judges for itself.
 * @param run.judgeApi - The judge API; null when the judge is a harness session, or no case has a judge check.
 * @param run.sandboxed - Whether `--sandbox` is set.
 * @throws {UsageError} As `requireJudgeWithoutTools` does.
 */
export function requireSafeJudge(run: {
  cases: Case[];
  chosen: Located[];
  judgeHarness: Located | undefined;
  judgeApi: JudgeApi | null;
  sandboxed: boolean;
}): void {
  if (run.judgeApi !== null) return;
  if (!run.cases.some((one) => one.checks.some(isJudged))) return;
  const judges = run.judgeHarness ? [run.judgeHarness] : run.chosen;
  requireJudgeWithoutTools(
    judges.map(({ harness }) => harness),
    run.sandboxed,
  );
}
