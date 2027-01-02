import type { Case } from "../cases/cases.js";
import { runtimeOf } from "../harnesses/runtime.js";
import type { Harness } from "../harnesses/shared.js";
import type { Located } from "../harnesses/index.js";
import { selectHarnesses } from "../harnesses/index.js";
import { judgeModelOf } from "./judge-warning.js";
import { isJudged } from "../checks/index.js";
import type { JudgeApi } from "./judge-api.js";
import { judgeFault } from "./judge-api.js";
import type { Config } from "../project.js";
import { MS_PER_SECOND } from "../seconds.js";
import { UsageError } from "../scope.js";

/** The judge API when no `judgeUrl` is set. */
export const DEFAULT_JUDGE_URL = "https://api.anthropic.com";
// The judge's own variable, which no harness ever gets, and the one that it shares with the agent.
export const OWN_KEY_VAR = "SKILL_EVALS_JUDGE_API_KEY";
const SHARED_KEY_VAR = "ANTHROPIC_API_KEY";

/**
 * Names the variable that the judge API's key is read from.
 * @param options - The options after the config file was applied.
 * @param options.judgeKeyVar - The variable that the user named, if any.
 * @returns That one; else the judge's own variable when it is set, and the shared one when it is not.
 */
export const judgeKeyVarOf = (options: {
  judgeKeyVar?: string | undefined;
}): string =>
  options.judgeKeyVar ??
  (process.env[OWN_KEY_VAR] ? OWN_KEY_VAR : SHARED_KEY_VAR);

const DEFAULT_TIMEOUT_SECONDS = 120;

/**
 * Sets up the judge API when the command uses it, before any harness starts.
 * @param cases - The cases of the suite.
 * @param options - The options after the config file was applied.
 * @param model - The judge's model, which `judgeModel` or the API's default gave.
 * @returns The API, or null when `judgeApi` is not set or no case has a judge check.
 * @throws {UsageError} When a case has a judge check and the key variable is not set.
 */
function judgeApiFor(
  cases: Case[],
  options: Config & { judgeHarness?: string | undefined },
  model: string,
): JudgeApi | null {
  const { judgeApi: kind, judgeTimeout: seconds = DEFAULT_TIMEOUT_SECONDS } =
    options;
  const keyVar = judgeKeyVarOf(options);
  if (kind === undefined) return null;
  if (options.judgeHarness) {
    console.error(
      "skill-evals: warning: --judge-harness is ignored, because judgeApi is set",
    );
  }
  if (!cases.some((one) => one.checks.some(isJudged))) return null;
  if (!process.env[keyVar]) {
    throw new UsageError(
      `a case has a judge check, but the judge API key is not set: set ${keyVar}${keyVar === SHARED_KEY_VAR ? `, or ${OWN_KEY_VAR} for a key that only the judge gets` : ""}`,
    );
  }
  return {
    kind: "anthropic",
    url: options.judgeUrl ?? DEFAULT_JUDGE_URL,
    model,
    keyVar,
    timeoutMs: seconds * MS_PER_SECOND,
    fallbacks: options.judgeFallbacks ?? true,
    env: process.env,
  };
}

/**
 * Asks the judge API, before any agent run is paid for, whether it takes the key and knows every judge model.
 * @param judgeApi - The judge API; null when the judge is a harness session.
 * @param cases - The cases that run; a case's own `judgeModel` is asked about too.
 * @throws {UsageError} When every request to the judge would fail.
 */
export async function requireJudgeReady(
  judgeApi: JudgeApi | null,
  cases: Case[],
): Promise<void> {
  if (judgeApi === null) return;
  const models = new Set(
    cases
      .filter((one) => one.checks.some(isJudged))
      .map((one) => one.judgeModel ?? judgeApi.model),
  );
  for (const model of models) {
    const fault = await judgeFault({ ...judgeApi, model });
    if (fault !== null) {
      throw new UsageError(`the judge cannot be used: ${fault}`);
    }
  }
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
 * Requires an effective model before a harness judge whose runtime demands one can be asked.
 * @param harnessId - The identifier of the harness that will judge the case.
 * @param caseDef - The applicable case, whose model override wins.
 * @param judgeModel - The fallback model from judge setup, not the case's actor model.
 * @throws {UsageError} When this case needs a judge and its judge model is missing.
 */
export function requireJudgeModel(
  harnessId: string,
  caseDef: Case,
  judgeModel: string | undefined,
): void {
  const error = runtimeOf(harnessId)?.judgeModelError;
  if (
    error !== undefined &&
    caseDef.checks.some(isJudged) &&
    !(caseDef.judgeModel ?? judgeModel)?.trim()
  ) {
    throw new UsageError(`${caseDef.id}: ${error}`);
  }
}

/**
 * Requires explicit models for applicable actor runs and harness judges whose runtimes require them.
 * @param applied - The applicable cases on each actor harness.
 * @param actorModel - The fallback actor model from CLI or config.
 * @param judging - The judge setup for the command.
 * @param judging.judgeApi - The API path, or null when using a harness.
 * @param judging.judgeHarness - The named judge, if one was selected.
 * @param judging.judgeModel - The fallback model from judge setup.
 * @throws {UsageError} When an applicable actor or judge run requires an explicit model that is missing.
 */
export function requireHarnessModels(
  applied: Record<string, Case[]>,
  actorModel: string | undefined,
  {
    judgeApi,
    judgeHarness,
    judgeModel,
  }: {
    judgeApi: JudgeApi | null;
    judgeHarness: Located | undefined;
    judgeModel: string | undefined;
  },
): void {
  for (const [actor, cases] of Object.entries(applied)) {
    const error = runtimeOf(actor)?.modelError;
    if (error !== undefined) {
      for (const caseDef of cases) {
        if (!(caseDef.model ?? actorModel)?.trim())
          throw new UsageError(`${caseDef.id}: ${error}`);
      }
    }
    if (judgeApi !== null) continue;
    const judgeId = judgeHarness?.harness.id ?? actor;
    for (const caseDef of cases)
      requireJudgeModel(judgeId, caseDef, judgeModel);
  }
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

/** What decides which harnesses judge the cases of a command. */
interface Judging {
  cases: Case[];
  /** The harnesses under test, each of which judges for itself when no judge harness is named. */
  chosen: Located[];
  /** The judge harness that was named; undefined when each harness judges for itself. */
  judgeHarness: Located | undefined;
  /** The judge API; null when the judge is a harness session, or no case has a judge check. */
  judgeApi: JudgeApi | null;
}

/**
 * Lists the harnesses that a command starts as the judge.
 * @param run - What the command settled.
 * @returns The adapters; none for a suite with no judge check and for the judge API.
 */
export const judgesOf = (run: Judging): Harness[] =>
  run.judgeApi === null && run.cases.some((one) => one.checks.some(isJudged))
    ? (run.judgeHarness ? [run.judgeHarness] : run.chosen).map(
        ({ harness }) => harness,
      )
    : [];

/**
 * Refuses a command whose judged checks would be answered by a judge harness that keeps its tools, unless the judge is
 * sandboxed or asked over the API. A suite with no `judge` check is never refused: a `decision` check makes no
 * harness call.
 * @param run - What the command settled.
 * @param run.sandboxed - Whether `--sandbox` is set.
 * @throws {UsageError} As `requireJudgeWithoutTools` does.
 */
export const requireSafeJudge = (
  run: Judging & { sandboxed: boolean },
): void => {
  requireJudgeWithoutTools(judgesOf(run), run.sandboxed);
};
