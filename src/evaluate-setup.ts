import { connect } from "./baseten.js";
import type { Case } from "./cases/cases.js";
import type { CaseLocations } from "./skill-cases.js";
import { rootsOf } from "./cases/case-roots.js";
import type { EvaluateOptions } from "./evaluate.js";
import type { SelectionOptions } from "./select.js";
import { loadSelection, selectionOf } from "./select.js";
import type { Label } from "./subject/subject.js";
import { requireNamed } from "./subject/subject-labels.js";
import { isDecision } from "./checks/index.js";
import type { DecisionService } from "./decision.js";
import type { HistoryMode } from "./history/history-types.js";
import type { NoiseFile } from "./noise.js";
import { readNoise } from "./noise.js";
import type { Config } from "./project.js";
import { MS_PER_SECOND } from "./seconds.js";
import { UsageError } from "./scope.js";

// A comparison has at least two subjects.
const COMPARED = 2;
/**
 * Reads how a case's history reaches the agent.
 * @param options - The options after the config file was applied, which checked the mode.
 * @returns `historyMode`; undefined when it is not set, which leaves each harness its own mode.
 */
export const historyModeOf = (options: Config): HistoryMode | undefined =>
  options.historyMode as HistoryMode | undefined;

/** What a comparison is judged with. */
export interface DeltaSetup {
  /** The bar for the suite delta; undefined for none. */
  minDelta: number | undefined;
  /** The seed of the bootstrap. */
  seed: number;
  /** True when `minDelta` was set and one subject has no delta to hold to it: it is ignored, and the report says so. */
  ignored: boolean;
  /** The noise file and where it was read from; null for none. */
  noise: { file: string; noise: NoiseFile } | null;
}

/**
 * Reads the options that only a comparison of two subjects uses, and refuses them for one subject.
 * @param options - The options after the config file was applied.
 * @param shape - How many subjects there are, and whether they are one subject run against itself.
 * @param shape.subjects - The number of subjects: 1 to 8.
 * @param shape.same - True for `calibrate`, which measures the noise and so ignores a bar and a noise file.
 * @returns The bar, the seed (default 1) and the noise file. With one subject a `minDelta` of the config is ignored.
 * @throws {UsageError} When the noise file is not one.
 */
export function requireDeltaSetup(
  options: Config,
  shape: { subjects: number; same: boolean },
): DeltaSetup {
  const { minDelta, seed = 1, noise: file } = options;
  const compared = shape.subjects >= COMPARED && !shape.same;
  return {
    minDelta: compared ? minDelta : undefined,
    ignored: minDelta !== undefined && shape.subjects < COMPARED,
    seed,
    noise:
      compared && file !== undefined ? { file, noise: readNoise(file) } : null,
  };
}

/**
 * Connects to the decision model when a case needs one, before any harness starts.
 * @param cases - The cases of the suite.
 * @param options - The options after the config file was applied.
 * @returns The decision model, or null when no case has a decision check.
 * @throws {UsageError} When a case has a decision check and the model or its API key is not set.
 */
export function decisionFor(
  cases: Case[],
  options: Config,
): DecisionService | null {
  const deciding = cases.filter((one) => one.checks.some(isDecision));
  const [first] = deciding;
  if (first === undefined) return null;
  const { decisionModel: model, decisionUrl: url } = options;
  const { decisionTimeout: seconds } = options;
  if (!model) {
    const named =
      deciding.length === 1
        ? `the case ${first.id} has`
        : `${String(deciding.length)} cases have`;
    throw new UsageError(
      `${named} a decision check, but no decision model is set: pass --decision-model or set decisionModel in the config file, or leave ${deciding.length === 1 ? "the case" : "them"} out with --not-case '${deciding.map(({ id }) => id).join(",")}'`,
    );
  }
  const timeoutMs = seconds === undefined ? undefined : seconds * MS_PER_SECOND;
  return connect({ model, url, env: process.env, timeoutMs });
}

/**
 * Pairs each subject with its label.
 * @param specs - What the caller passed as `subjects`.
 * @param names - The labels that `--subjects` gave, one for each spec; absent for `--a`, `--b` and `--subject`.
 * @returns With names, each subject under its own; else "subject" for one, and "a" for the baseline and "b" for the
 *   subject under test for two.
 * @throws {UsageError} When there are not one or two subjects without names, or the names are not 2 to 8 distinct labels.
 */
export function labelled(
  specs: string[],
  names?: string[],
): { label: Label; spec: string }[] {
  if (names !== undefined) {
    return requireNamed(
      specs.map((spec, at) => ({ label: names[at] ?? "", spec })),
    );
  }
  const [first, second, ...more] = Array.isArray(specs) ? specs : [];
  if (first === undefined || more.length > 0) {
    throw new UsageError("subjects must hold one or two subjects");
  }
  return second === undefined
    ? [{ label: "subject", spec: first }]
    : [
        { label: "a", spec: first },
        { label: "b", spec: second },
      ];
}

/**
 * Loads the cases the options name.
 * @param options - The options after the config file was applied.
 * @returns The cases that the selection options choose.
 */
export const casesOf = (
  options: SelectionOptions &
    Pick<EvaluateOptions, "lenient" | "onWarning"> &
    CaseLocations,
): Case[] =>
  loadSelection(rootsOf(options), selectionOf(options), {
    lenient: options.lenient ?? false,
    ...(options.onWarning && { onWarning: options.onWarning }),
  });
