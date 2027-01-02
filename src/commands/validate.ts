import path from "node:path";
import { requireApproved } from "../approval.js";
import { caseSkillDirs } from "../skill-cases.js";
import { deepLints } from "../blinding/blinding-deep.js";
import { DEFAULT_BLINDING_WORDS } from "../blinding/blinding.js";
import { historyModeOf } from "../evaluate-setup.js";
import type { Lint } from "../lint.js";
import { lintLine } from "../lint.js";
import { EXIT } from "../exit-codes.js";
import type { Case } from "../cases/cases.js";
import { exclusionsOf } from "../exclusions.js";
import { installedOf } from "../harnesses/index.js";
import type { Project } from "../project.js";
import { dirsOf, rootsOf } from "../cases/case-roots.js";
import type { LintContext } from "./validate-lints.js";
import { LINTS, applicabilityOf } from "./validate-lints.js";
import { readNoise } from "../noise.js";
import { CONFIG_FILE, withConfig } from "../project.js";
import { loadSelection, selectionOf } from "../select.js";
import { UsageError } from "../scope.js";
import { resolveSubject } from "../subject/subject.js";
import type { Subject } from "../subject/subject.js";
import type { Options } from "../usage.js";

/**
 * Runs every lint on the loaded cases, and the deep scan of the setup paths when `--deep` is set.
 * @param cases - The loaded cases.
 * @param given - The resolved subject, the project, and the options after the config file was applied.
 * @param given.subject - The subject, or null when it did not resolve.
 * @param given.project - Where the config file and the default cases directory are.
 * @param given.options - The options of the command, with the config's `blindingWords`, `deep` and the limits.
 * @returns What the lints found.
 */
async function lintsOf(
  cases: Case[],
  given: {
    subject: Subject | null;
    project: Project;
    options: ReturnType<typeof withConfig<Options>>;
  },
): Promise<Lint[]> {
  const { subject, project, options } = given;
  const context: LintContext = {
    subject,
    harnesses: installedOf(),
    project,
    casesDir: dirsOf(rootsOf(options)).join(", "),
    historyMode: historyModeOf(options),
    blindingWords: options.blindingWords,
    ...(options.maxJudgedWeightShare === undefined
      ? {}
      : { maxJudgedWeightShare: options.maxJudgedWeightShare }),
  };
  context.applicability = applicabilityOf(cases, context);
  return [
    ...LINTS.flatMap((lint) => lint(cases, context)),
    ...(options.deep === true
      ? await deepLints(cases, options.blindingWords ?? DEFAULT_BLINDING_WORDS)
      : []),
  ];
}

/**
 * Makes sure that someone has agreed to run the setup steps of the cases.
 * @param cases - The loaded cases.
 * @param options - The options after the config file was applied.
 * @param project - Where the config file is.
 * @throws {UsageError} When a case has setup steps and the cases are not approved.
 */
async function approveSteps(
  cases: Case[],
  options: ReturnType<typeof withConfig<Options>>,
  project: Project,
): Promise<void> {
  const prepared = cases.filter(({ setup }) => setup.length > 0);
  if (prepared.length === 0) return;
  await requireApproved(
    {
      casesDirs: dirsOf(rootsOf(options)),
      cases: prepared,
      configFile: path.join(project.root, CONFIG_FILE),
      runs: "setup steps",
    },
    { yes: options.yes, automatic: options.casesFrom !== "flag" },
  );
}

/**
 * Checks a suite without running it, and prints every problem and warning at once. No harness is started and no model
 * is called.
 * @param given - The options of the command line: `subject`, `cases`, `lenient`, `deep` and the selection.
 * @param project - Where the config file and the default cases directory are.
 * @returns The exit code: 2 when any case does not load or a lint finds a problem, else 0. A blinding word is a warning;
 *   an `x-unblinded` without a `why` does not load.
 */
export async function validate(
  given: Options,
  project: Project,
): Promise<number> {
  const options = withConfig(project, given);
  const roots = rootsOf(options);
  const found: Lint[] = [];
  const problem = (caseId: string, text: string): void => {
    found.push({ level: "problem", caseId, text });
  };
  const cases = loadSelection(roots, selectionOf(options), {
    lenient: options.lenient ?? false,
    onError: problem,
    onWarning: (text, caseId) => {
      found.push({ level: "warning", caseId, text });
    },
  });
  if (options.deep) await approveSteps(cases, options, project);
  const spec = options.subject ?? project.root;
  const attempt = <Made>(at: string, make: () => Made): Made | null => {
    try {
      return make();
    } catch (error) {
      if (!(error instanceof UsageError)) throw error;
      problem(at, error.message);
      return null;
    }
  };
  const { noise, rules, instructionFile } = options;
  if (noise !== undefined)
    attempt(`${CONFIG_FILE} "noise"`, () => readNoise(noise));
  const subject = attempt(spec, () =>
    resolveSubject("subject", spec, {
      ...project,
      left: exclusionsOf(options, project.cwd),
      rules: { rules, instructionFile },
      caseSkills: caseSkillDirs(options.cases),
    }),
  );
  try {
    found.push(...(await lintsOf(cases, { subject, project, options })));
  } finally {
    subject?.dispose();
  }
  const problems = found.filter(({ level }) => level === "problem");
  const warnings = found.filter(({ level }) => level === "warning");
  console.log(
    [
      ...[...problems, ...warnings].map(lintLine),
      `${String(cases.length)} cases, ${String(problems.length)} problems, ${String(warnings.length)} warnings`,
    ].join("\n"),
  );
  return problems.length > 0 ? EXIT.usage : EXIT.ok;
}
