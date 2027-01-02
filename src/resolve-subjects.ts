import { exclusionsOf } from "./exclusions.js";
import { runtimeOf } from "./harnesses/runtime.js";
import type { Context, Prepared } from "./prepare.js";
import { requireNoRulesClash } from "./rules-clash.js";
import { UsageError } from "./scope.js";
import { caseSkillDirs } from "./skill-cases.js";
import { NoSkillsError } from "./subject/subject-content.js";
import type { Label, Subject, SubjectScope } from "./subject/subject.js";
import { resolveSubject } from "./subject/subject.js";
import { canonical } from "./tree-hash.js";

/**
 * Resolves a baseline that no flag named. A new skill is not on the default branch yet, so a branch with no skill is
 * compared as no skill, and a line says so.
 * @param label - Its label.
 * @param spec - The default branch.
 * @param scope - What the subject resolves against.
 * @returns The subject.
 */
function resolveBase(label: Label, spec: string, scope: SubjectScope): Subject {
  try {
    return resolveSubject(label, spec, scope);
  } catch (error) {
    if (!(error instanceof NoSkillsError)) throw error;
    console.error(
      `skill-evals: ${spec} has no skill yet, so A is no skill (--a none)`,
    );
    return resolveSubject(label, "none", scope);
  }
}

/**
 * Refuses to compare the baseline with itself, which costs money and measures only chance.
 * @param subjects - The resolved subjects, the baseline first.
 * @throws {UsageError} Naming the first subject that loads the same files, skills and rules as the baseline.
 */
function requireDistinct(subjects: Subject[]): void {
  const [base, ...others] = subjects;
  const loads = ({ revision, skills, rules }: Subject): string =>
    canonical([revision, skills, rules]);
  const same = others.find((one) => base && loads(one) === loads(base));
  if (base === undefined || same === undefined) return;
  throw new UsageError(
    `${base.label} (${base.spec}) and ${same.label} (${same.spec}) hold the same skills, so the comparison would measure only chance; edit the skill, compare with an earlier version (--a HEAD~1) or with no skill (--a none), or pass --allow-identical to run it anyway`,
  );
}

/**
 * Resolves the subjects of a command. Each is exported to a temp directory.
 * @param prepared - What `prepare` returned.
 * @param into - Receives each subject as it is resolved, so that the caller can dispose of those that were made when a
 *   later one fails.
 * @throws {UsageError} When a subject cannot be found or loaded, when two hold the same skills, or when the cases or
 *   output directory is, or contains, one. The output directory is the one the command writes to: with `resume`, that
 *   directory.
 */
export function resolveAll(prepared: Prepared, into: Subject[]): void {
  const { context, project, pairs } = prepared;
  const { options, cwd } = context;
  const scope = {
    ...project,
    left: exclusionsOf(
      { ...options, outDir: context.resumed ?? options.outDir },
      cwd,
    ),
    rules: { rules: options.rules, instructionFile: options.instructionFile },
    strippers: context.selection.chosen.map(({ harness }) => harness),
    named: prepared.named,
    caseSkills: caseSkillDirs(options.cases),
  };
  for (const { label, spec } of pairs) {
    const first = into[0];
    if (first === undefined && options.defaultBase === true) {
      into.push(resolveBase(label, spec, scope));
    } else if (context.shared && first !== undefined) {
      // One export, two labels: the second subject is the first under another name, and removes nothing.
      into.push({ ...first, label, dispose: () => undefined });
    } else into.push(resolveSubject(label, spec, scope));
  }
  if (!context.shared && options.allowIdentical !== true) requireDistinct(into);
  requireLoadable(context, into);
}

/**
 * Refuses subjects that a harness of the command could not load.
 * @param context - What `prepare` settled.
 * @param subjects - The resolved subjects.
 * @throws {UsageError} For a plugin under a harness that takes none, or a rule that a case's own files would collide with.
 */
function requireLoadable(context: Context, subjects: Subject[]): void {
  if (subjects.some(({ kind }) => kind === "plugin")) {
    for (const [id, cases] of Object.entries(context.parts.ran)) {
      const error = cases.length > 0 ? runtimeOf(id)?.pluginError : undefined;
      if (error !== undefined) throw new UsageError(error);
    }
  }
  requireNoRulesClash(
    context.selection.chosen.map(({ harness }) => ({
      harness,
      cases: context.parts.ran[harness.id] ?? [],
    })),
    subjects,
  );
}
