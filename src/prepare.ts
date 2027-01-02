import fs from "node:fs";
import path from "node:path";
import { caseSkillDirs } from "./skill-cases.js";
import { requireBlindRun } from "./blinding/blinding-runtime.js";
import { DEFAULT_BLINDING_WORDS } from "./blinding/blinding.js";
import type { Partition } from "./applicability.js";
import { requireTar } from "./archive.js";
import { warnBilledKey } from "./billing.js";
import { partitionApplicable } from "./applicability.js";
import type { Case } from "./cases/cases.js";
import type { CaseLocations } from "./skill-cases.js";
import { dirsOf, rootsOf } from "./cases/case-roots.js";
import type { DecisionService } from "./decision.js";
import type { EvaluateOptions } from "./evaluate.js";
import {
  casesOf,
  decisionFor,
  labelled,
  requireJobs,
  requireDeltaSetup,
  requireHistoryMode,
  requireMaxInvalid,
  requireUsable,
} from "./evaluate-setup.js";
import type { DeltaSetup } from "./evaluate-setup.js";
import { exclusionsOf } from "./exclusions.js";
import { requireLimits } from "./evaluate-limits.js";
import type { Limits } from "./gate.js";
import type { Located } from "./harnesses/index.js";
import type { HistoryMode } from "./history/history-types.js";
import {
  requireIsolatedRun,
  requireLoadable,
  requireLogins,
  selectHarnesses,
} from "./harnesses/index.js";
import type { JudgeApi } from "./judge/judge-api.js";
import type { SandboxCapability } from "./os-sandbox.js";
import { requireSandbox } from "./os-sandbox.js";
import { requireExposable } from "./sandbox-masks.js";
import {
  OWN_KEY_VAR,
  judgeHarnessOf,
  judgesOf,
  judgeSetup,
  requireHarnessModels,
  requireSafeJudge,
} from "./judge/judge-config.js";
import type { Config, Project } from "./project.js";
import { findProject, withConfig } from "./project.js";
import { requireUnlocked } from "./lock.js";
import { reportFormats } from "./report/formats.js";
import { resumeDir } from "./resume.js";
import { requireFresh } from "./store.js";
import { modesOf } from "./run/run.js";
import { withheld } from "./run/run-plan.js";
import type { PlanBase } from "./run/run-loop.js";
import { requireSupportedPlatform } from "./scope.js";
import type { Label, Subject } from "./subject/subject.js";
import { barSubjectOf, requireSubjectsFit } from "./subject/subject-labels.js";
import { resolveSubject } from "./subject/subject.js";
import { requireNoRulesClash } from "./rules-clash.js";

/** What a command settles before it resolves any subject. */
export interface Context {
  options: Omit<Config, "cases"> &
    CaseLocations &
    Pick<EvaluateOptions, "outDir" | "useCache" | "rateLimitBackoffMs">;
  decision: DecisionService | null;
  decisionModel: string | undefined;
  selection: { chosen: Located[]; reason: string };
  judgeHarness: Located | undefined;
  judgeModel: string | undefined;
  judgeApi: JudgeApi | null;
  model: string | undefined;
  minScore: number | undefined;
  /** What a comparison is judged with: the delta bar, the seed, and the noise file. */
  delta: DeltaSetup;
  /** True when the two subjects are one subject run against itself, as `calibrate` does. */
  shared: boolean;
  /** The label of the subject that the pass bars apply to: the last unless `--bar-subject` named another. */
  barSubject: string;
  /** The share of the planned runs that may be invalid before the command exits 3. */
  maxInvalid: number;
  /** `--history-mode`; undefined leaves each harness its own mode. */
  historyMode: HistoryMode | undefined;
  reps: number;
  cases: Case[];
  parts: Partition;
  jobs: number;
  /** The retries and the cost and time limits. */
  limits: Limits;
  /** What the machine's sandbox can enforce, worked out once; null without `--sandbox`. */
  sandbox: SandboxCapability | null;
  /** The project root, which the `no_writes_outside_workspace` check watches. */
  projectRoot: string;
  /** The words that tell the agent it is being evaluated: the config's `blindingWords`, or the default list. */
  blindingWords: readonly string[];
  /** The directory of the earlier command to continue; undefined for a fresh run. */
  resumed: string | undefined;
  cwd: string;
}

/** What `prepare` returns. */
export interface Prepared {
  context: Context;
  project: Project;
  pairs: { label: Label; spec: string }[];
  /** True when the subjects came from `--subjects`. */
  named: boolean;
}

/**
 * Names the subjects of a command and the one that the pass bars apply to.
 * @param given - What the command line said.
 * @param given.specs - The subjects as typed.
 * @param given.names - Their labels, for `--subjects`; absent for the default labels.
 * @param given.wanted - `--bar-subject`; absent for the last subject.
 * @returns Each subject with its label, and the bar subject's label.
 * @throws {UsageError} For a count or label that no command takes, or a `--bar-subject` that is no label.
 */
function subjectsNamed(given: {
  specs: string[];
  names: string[] | undefined;
  wanted: string | undefined;
}): { pairs: { label: Label; spec: string }[]; barSubject: string } {
  const pairs = labelled(given.specs, given.names);
  return {
    pairs,
    barSubject: barSubjectOf(
      pairs.map(({ label }) => label),
      given.wanted,
    ),
  };
}

/**
 * Reads the options that size and shape the runs, and checks the ones that need a tool on the machine.
 * @param options - The options after the config file was applied.
 * @returns The reps, the jobs, the share of runs that may be invalid, the history mode, and what the sandbox can
 *   enforce (null without `--sandbox`).
 * @throws {UsageError} For a value that no run could use, a report format that does not exist, `--keep-workspaces`
 *   without `tar`, or `--sandbox` on a machine with no sandbox backend.
 */
function settingsOf(options: Context["options"]) {
  const reps = requireUsable(options);
  const jobs = requireJobs(options);
  const maxInvalid = requireMaxInvalid(options);
  const historyMode = requireHistoryMode(options);
  reportFormats(options);
  if (options.keepWorkspaces) requireTar();
  const sandbox = options.sandbox ? requireSandbox() : null;
  if (sandbox)
    requireExposable(options.sandboxExpose ?? [], dirsOf(rootsOf(options)));
  return { reps, jobs, maxInvalid, historyMode, sandbox };
}

/**
 * Loads the cases the command runs.
 * @param options - The options after the config file was applied.
 * @param same - True for a calibration, which measures noise and holds nothing to a bar, so no bar of a case reaches it.
 * @returns The selected cases.
 */
const loaded = (options: Context["options"], same: boolean): Case[] =>
  casesOf(options).map((one) =>
    same ? { ...one, minScore: undefined, minDelta: undefined } : one,
  );

/**
 * Settles everything that can be wrong with a command line before any harness starts or any file is written.
 * @param given - The options of `run` or `score`, as `evaluate` takes them.
 * @param look - How the command uses the output directory.
 * @param look.inspect - True for `plan`, which reads the output directory of an earlier command and writes nothing: it
 *   skips the checks of the directory that a command that runs must pass.
 * @param look.blind - False for a command that starts nothing (`plan` and `--dry-run`): the check of what the agent
 *   could see of the machine is skipped.
 * @returns What the command works with.
 * @throws {UsageError} For a wrong option, case file, config file or harness; for an output directory that a live
 *   command holds; and, without `resume`, for one that already holds runs. `--dry-run` raises these too.
 */
export function prepare(
  given: Omit<EvaluateOptions, "onRun">,
  look: { inspect?: boolean; blind?: boolean } = {},
): Prepared {
  const {
    cwd = process.cwd(),
    subjects: specs,
    labels: names,
    barSubject: wanted,
    ...rest
  } = given;
  requireSupportedPlatform();
  const { pairs, barSubject } = subjectsNamed({ specs, names, wanted });
  const project = findProject(cwd);
  const options = withConfig(project, rest);
  const settings = settingsOf(options);
  const resumed = resumeDir(options, cwd);
  if (look.inspect !== true) requireUsableOut(resumed, options.outDir, cwd);
  const selection = selectHarnesses(options.harness);
  const judgeHarness = judgeHarnessOf(options);
  if (options.isolated) requireIsolatedRun(selection.chosen, judgeHarness);
  const same = given.sameSubject ?? false;
  const cases = loaded(options, same);
  const delta = requireDeltaSetup(options, { subjects: pairs.length, same });
  requireSubjectsFit({ names, pairs, barSubject, delta, cases });
  const judging = { ...judgeSetup(cases, options), judgeHarness };
  const spending = { cases, chosen: selection.chosen, ...judging };
  requireSafeJudge({ ...spending, sandboxed: options.sandbox === true });
  const decision = decisionFor(cases, options);
  const blindingWords = blindingOf(options, look, {
    ...judging,
    cases,
    selection,
    decision,
  });
  const parts = partitionApplicable(selection.chosen, cases, settings);
  requireStartable(parts.ran, { ...spending, model: options.model }, look);
  warnBilledKey(selection.chosen, OWN_KEY_VAR);
  const context: Context = {
    options,
    decision,
    decisionModel: options.decisionModel,
    selection,
    ...judging,
    model: options.model,
    minScore: same ? undefined : options.minScore,
    delta,
    shared: same,
    barSubject,
    ...settings,
    limits: requireLimits(options, spending),
    projectRoot: project.root,
    blindingWords,
    resumed,
    cwd,
    cases,
    parts,
  };
  return { context, project, pairs, named: names !== undefined };
}

/**
 * Refuses a harness, or a judge, that could not start for want of a model or of a login variable.
 * @param ran - The cases that run, by harness.
 * @param run - What the command settled.
 * @param look - How the command uses what it settles.
 * @param look.blind - False for a command that starts nothing, which needs no login.
 * @throws {UsageError} Naming what is missing.
 */
function requireStartable(
  ran: Partition["ran"],
  run: Parameters<typeof judgesOf>[0] &
    Pick<Context, "judgeModel"> & { model: string | undefined },
  look: { blind?: boolean },
): void {
  requireHarnessModels(ran, run.model, run);
  if (look.blind === false) return;
  const chosen = run.chosen.filter(({ harness: { id } }) => ran[id]?.length);
  const judges = judgesOf({ ...run, chosen });
  requireLogins([...chosen.map(({ harness }) => harness), ...judges]);
}

/**
 * Settles the blinding words, and, for a command that runs, checks what the agent could see of the machine.
 * @param options - The options after the config file was applied.
 * @param look - Whether to check; a command that starts nothing (`plan`, `--dry-run`) checks nothing.
 * @param look.blind - False to skip the check. Default: check.
 * @param run - What the command settled so far.
 * @param run.cases - The cases, whose `env` the agent gets.
 * @param run.selection - The harnesses that run.
 * @param run.judgeApi - The judge API, whose key no harness gets.
 * @param run.decision - The decision service, whose key no harness gets.
 * @returns The config's `blindingWords`, or the default list.
 * @throws {UsageError} When the temp directory or an environment variable would tell the agent that it is being evaluated.
 */
function blindingOf(
  options: Context["options"],
  look: { blind?: boolean },
  run: Pick<Context, "cases" | "selection" | "judgeApi" | "decision">,
): readonly string[] {
  const words = options.blindingWords ?? DEFAULT_BLINDING_WORDS;
  const { decision, judgeApi } = run;
  if (look.blind !== false) {
    requireBlindRun({
      words,
      pass: options.env ?? [],
      cases: run.cases,
      chosen: run.selection.chosen,
      withheldBy: (harness) =>
        withheld({ decision, judgeApi: judgeApi ?? undefined, harness }),
    });
  }
  return words;
}

/**
 * Checks the output directory of a command that runs: first its lock, then, for a fresh command, that it holds no runs.
 * @param resumed - The directory of `--resume`, or undefined.
 * @param outDir - `--out` as given, or undefined for a new temp directory, which is always usable.
 * @param cwd - What a relative `outDir` resolves against.
 * @throws {UsageError} When a live command holds the directory, or a fresh command would empty the runs in it.
 */
function requireUsableOut(
  resumed: string | undefined,
  outDir: string | undefined,
  cwd: string,
): void {
  const dir =
    resumed ?? (outDir === undefined ? undefined : path.resolve(cwd, outDir));
  if (dir === undefined || !fs.existsSync(dir)) return;
  requireUnlocked(dir);
  if (resumed === undefined) requireFresh(dir);
}

/**
 * Resolves the subjects of a command. Each is exported to a temp directory.
 * @param prepared - What `prepare` returned.
 * @param into - Receives each subject as it is resolved, so that the caller can dispose of those that were made when a
 *   later one fails.
 * @throws {UsageError} When a subject cannot be found or loaded, or the cases or output directory is, or contains, it.
 *   The output directory is the one the command writes to: with `resume`, that directory.
 */
export function resolveAll(prepared: Prepared, into: Subject[]): void {
  const { context, project, pairs } = prepared;
  const { options, cwd } = context;
  const left = exclusionsOf(
    { ...options, outDir: context.resumed ?? options.outDir },
    cwd,
  );
  for (const { label, spec } of pairs) {
    const first = into[0];
    // One export, two labels: the second subject is the first under another name, and removes nothing.
    if (context.shared && first !== undefined) {
      into.push({ ...first, label, dispose: () => undefined });
      continue;
    }
    into.push(
      resolveSubject(label, spec, {
        ...project,
        left,
        rules: {
          rules: options.rules,
          instructionFile: options.instructionFile,
        },
        strippers: context.selection.chosen.map(({ harness }) => harness),
        named: prepared.named,
        caseSkills: caseSkillDirs(options.cases),
      }),
    );
  }
  for (const { harness } of context.selection.chosen) {
    if (context.parts.ran[harness.id]?.length) requireLoadable(harness, into);
  }
  requireNoRulesClash(
    context.selection.chosen.map(({ harness }) => ({
      harness,
      cases: context.parts.ran[harness.id] ?? [],
    })),
    into,
  );
}

/**
 * Gathers what the runs of a command are made from.
 * @param context - What `prepare` settled.
 * @param subjects - The resolved subjects.
 * @param outDir - The output directory.
 * @returns The plan, without the parts that only a command that runs needs.
 */
export const basePlan = (
  context: Context,
  subjects: Subject[],
  outDir: string,
): PlanBase => ({
  chosen: context.selection.chosen,
  judgeOf: (located) => ({
    ...(context.judgeHarness ?? located),
    model: context.judgeModel,
  }),
  applied: context.parts.ran,
  reps: context.reps,
  subjects,
  jobs: context.jobs,
  limits: context.limits,
  settings: {
    decision: context.decision,
    decisionModel: context.options.decisionModel,
    decisionUrl: context.options.decisionUrl,
    judgeApi: context.judgeApi ?? undefined,
    pass: context.options.env,
    model: context.model,
    isolated: modesOf(context.options).isolated,
    historyMode: context.historyMode,
    lenient: modesOf(context.options).lenient,
    keepWorkspaces: context.options.keepWorkspaces ?? false,
    outDir,
    sandbox: context.sandbox ?? undefined,
    projectRoot: context.projectRoot,
    blinding: { words: context.blindingWords, warned: new Set<string>() },
    casesDirs: dirsOf(rootsOf(context.options)),
    sandboxExpose: context.options.sandboxExpose,
  },
});
