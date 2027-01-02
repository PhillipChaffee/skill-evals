import fs from "node:fs";
import path from "node:path";
import { NO_EXCLUSIONS, globsFor } from "../exclusions.js";
import type { Exclusions } from "../exclusions.js";
import { askGit } from "../git.js";
import type { Image } from "../image.js";
import { imageOf } from "../image.js";
import type { Export } from "../isolate.js";
import { exportSubject } from "../isolate.js";
import type { Stripped, SubjectOptions } from "./subject-options.js";
import { parseSpec } from "./subject-options.js";
import type { Stripper } from "./subject-variant.js";
import {
  applyOptions,
  providedIn,
  requireStrippable,
  rulesUnder,
} from "./subject-variant.js";
import type { Project } from "../project.js";
import { UsageError } from "../scope.js";
import { leaves } from "../paths.js";
import { canonical, hashTree } from "../tree-hash.js";
import type { RulesOptions, SubjectRules } from "./subject-rules.js";
import type { Content } from "./subject-content.js";
import { contentOf, warnLeftOut } from "./subject-content.js";

/**
 * A subject's name in the results. A comparison of two has the labels "a" and "b", a single subject is "subject", and
 * `--subjects name=spec,...` names each one: lowercase letters, digits and hyphens, starting with a letter.
 */
export type Label = string;

/** The part of a subject that goes into `results.json` and the report. */
export interface SubjectSummary {
  label: Label;
  /** What the user named: "none", a directory, or a git ref of the project; without the options after its colon. */
  spec: string;
  /**
   * The options of the spec in one canonical text, such as `hooks=off,skills=only:magic-*`. Absent from the results of
   * a subject that has none, which is every subject of 0.0.1.
   */
  options?: string;
  /**
   * "plugin" is a directory with a harness's plugin packaging, loaded the way that harness loads a local plugin;
   * "skills" is a plain folder of skills, copied to where each harness discovers skills; "none" loads nothing.
   */
  kind: "plugin" | "skills" | "none";
  /** Null for "none". What the user named; for a git ref, the project. A run loads a copy of it, never this. */
  dir: string | null;
  /** The names of the skills found in dir, sorted. */
  skills: string[];
  /**
   * The names of the agents that the subject gives the harness, as the harness lists them. Absent for "none", for a
   * harness that does not say where it reads them from, and from earlier results.
   */
  agents?: string[];
  /** The events that the subject's hooks are for, such as `SessionStart`. Absent where `agents` is. */
  hooks?: string[];
  /** Set when spec is a git ref. */
  commit: string | null;
}

/** What a run loads into the harness. */
export interface Subject extends SubjectSummary {
  /** Skill name to its directory in `dir`. */
  skillDirs: Record<string, string>;
  /** A plugin's own name from its manifest, which prefixes its skills in the skill tool; null for any other subject. */
  pluginName: string | null;
  /** The subject's files on disk, until `dispose`; null for "none". What the subject excludes is not there. */
  exported: string | null;
  /** The same files in memory, which every run writes its own copy from; null for "none". */
  image: Image | null;
  /**
   * The rules the subject names (`rules`, `instructionFile` of the config), which the adapter installs; null when the
   * config names none, and always null for "none".
   */
  rules: SubjectRules | null;
  /** The options of the spec in one canonical text; "" for none. */
  options: string;
  /** The agents and skills that the options removed from the export, which a harness must not report as loaded. */
  stripped: Stripped;
  /** Whether the spec said `rules=on` or `rules=off`; null when it said neither, so the configured behaviour applies. */
  rulesOption: "on" | "off" | null;
  /** The subject's files that changed in the source directory since it was resolved; none for a git ref and "none". */
  sourceChanges: () => string[];
  /**
   * What a reused result must share: the content hash of the export, which has left out what the subject excludes, for
   * a directory and for a git ref alike; "none" for "none".
   */
  revision: string;
  /** Removes the export from disk. The image stays. */
  dispose: () => void;
}

/** What only a subject that is not "none" has. */
type WithContent = Pick<Content, "kind" | "dir">;

/**
 * Tells a subject with a directory from the "none" baseline.
 * @param subject - A subject or its summary.
 * @returns True for a plugin or a skills folder, which narrows `dir` to a string.
 */
export const hasContent = <S extends Pick<SubjectSummary, "kind" | "dir">>(
  subject: S,
): subject is S & WithContent => subject.kind !== "none";

/**
 * Names what a run of a subject loads, whatever the subject is called.
 * @param subject - One side of a comparison.
 * @returns A text that two subjects share when their files, skills and rules are the same.
 */
export const loadsOf = (subject: Subject): string =>
  canonical([
    subject.revision,
    subject.skills,
    subject.rulesOption === "off" ? null : subject.rules,
  ]);

/** Where a subject's files are, before they are exported. */
interface Located {
  /** A directory as it is on disk, or the project for a git ref. */
  dir: string;
  commit: string | null;
}

/**
 * Locates the files of a subject. A directory is used as it is. Anything else must be a git ref of the project.
 * @param flag - How the user named the subject, for an error message.
 * @param spec - A directory, relative to the working directory, or a git ref.
 * @param project - Where a ref is looked up.
 * @returns The directory, or the project and the commit of the ref.
 * @throws {UsageError} When spec is neither a directory nor a ref of the project.
 */
function locate(flag: string, spec: string, project: Project): Located {
  const dir = path.resolve(project.cwd, spec);
  if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
    return { dir: fs.realpathSync.native(dir), commit: null };
  }
  if (!project.isGitRepo) {
    throw new UsageError(
      `${flag}: not a directory, and it cannot be a git ref because ${project.root} is not in a git repository`,
    );
  }
  const answer = askGit(project.root, [
    "rev-parse",
    "--verify",
    "--quiet",
    `${spec}^{commit}`,
  ]);
  if (answer.kind !== "ok") {
    throw new UsageError(
      `${flag}: not a directory and not a git ref of ${project.root}`,
    );
  }
  return { dir: project.root, commit: answer.out.trim() };
}

/** Where a command's subjects are looked up, and what their exports leave out. */
export interface SubjectScope extends Project {
  /** Default: nothing besides `.git` and `node_modules`. */
  left?: Exclusions;
  /** The config's `rules` and `instructionFile`. Default: none. */
  rules?: RulesOptions;
  /** The harnesses that will run, which remove the hooks and agents that a spec switches off. Default: none is asked. */
  strippers?: Stripper[];
  /** True when the subject came from `--subjects`, which names it in errors as `--subjects <label>`. Default: false. */
  named?: boolean;
  /**
   * The real paths of the working tree's skills with cases. A subject also loads every skill in the folder of each one
   * that lies inside it. Default: none.
   */
  caseSkills?: readonly string[];
}

/**
 * Places the skills with cases inside a subject.
 * @param root - The subject's directory; for a git ref, the project root.
 * @param skills - The working tree's skills with cases, as real paths.
 * @returns Each skill that lies inside the subject, relative to it.
 */
function skillsInside(root: string, skills: readonly string[]): string[] {
  return skills
    .map((folder) => path.relative(root, folder))
    .filter((relative) => !leaves(relative));
}

/**
 * Puts the flag that named a subject in front of a usage error.
 * @param flag - How the user named the subject.
 * @param work - What may fail.
 * @returns What the work returned.
 * @throws {UsageError} The same failure, starting with the flag.
 */
function underFlag<T>(flag: string, work: () => T): T {
  try {
    return work();
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    throw new UsageError(`${flag}: ${error.message}`);
  }
}

/**
 * Makes the baseline subject, which loads nothing.
 * @param label - The subject's place in the comparison.
 * @returns The subject.
 */
const baseline = (label: Label): Subject => ({
  label,
  spec: "none",
  kind: "none",
  dir: null,
  skills: [],
  skillDirs: {},
  pluginName: null,
  commit: null,
  exported: null,
  image: null,
  rules: null,
  options: "",
  stripped: { agents: [], skills: [] },
  rulesOption: null,
  sourceChanges: () => [],
  revision: "none",
  dispose: () => undefined,
});

/**
 * Names how the user gave a subject, for an error message.
 * @param label - The subject's label.
 * @param given - The spec as typed, options included.
 * @param named - True for a subject of `--subjects`.
 * @returns `--subjects <label>=<spec>` for a named subject; else `--a <spec>`, `--b <spec>` or `--subject <spec>`.
 */
const flagOf = (label: Label, given: string, named: boolean): string =>
  named || !["a", "b", "subject"].includes(label)
    ? `--subjects ${label}=${given}`
    : `--${label} ${given}`;

/**
 * Cuts an export down to what the subject is, and applies the options of its spec.
 * @param exported - The export.
 * @param how - What shapes it.
 * @param how.scope - The config's rules, and the harnesses that will run.
 * @param how.options - The options of the spec.
 * @param how.named - Where the subject came from.
 * @returns What a run loads.
 * @throws {UsageError} When the export holds nothing to load, a link that leads out of it, or an option fails.
 */
function shaped(
  exported: Export,
  how: {
    scope: SubjectScope;
    options: SubjectOptions;
    named: Parameters<typeof contentOf>[1];
  },
): Content &
  Pick<
    Subject,
    "rules" | "stripped" | "image" | "revision" | "agents" | "hooks"
  > {
  const { scope, options, named } = how;
  const { flag, ownName, caseSkills, source } = named;
  const { dir, leftOut } = exported;
  const whole = contentOf(dir, { ...named, leftOut });
  const config = scope.rules ?? {};
  const rules = rulesUnder(options.rules, { config, root: dir, flag });
  // A folder of skills is its skills and its rules, and not the project around them.
  const wanted = [
    ...Object.values(whole.skillDirs).map((skill) =>
      path.relative(source, skill),
    ),
    rules?.dir ?? null,
    rules?.instructionFile ?? null,
  ].filter((one) => one !== null);
  const stripped = underFlag(flag, () => {
    exported.settle(whole.kind === "plugin" ? null : wanted);
    warnLeftOut(whole, flag, leftOut);
    return applyOptions(dir, {
      options,
      flag,
      strippers: scope.strippers,
      ownName,
      shown: source,
      caseSkills,
    });
  });
  return {
    ...contentOf(dir, named),
    ...providedIn(dir, scope.strippers),
    rules,
    stripped,
    image: imageOf(dir),
    revision: hashTree(dir),
  };
}

/**
 * Turns what the user named into something a harness can load. A subject is never loaded in place: it is exported
 * once, and each run loads its own copy of the export. The options of the spec (`<spec>:hooks=off,...`) are applied to
 * that export only: the source is never touched.
 * @param label - The subject's place in the comparison.
 * @param given - `none`, a directory (as it is on disk, uncommitted changes included), or a git ref of the project,
 *   followed by `:` and options when it has any. An existing path that holds a colon is a path, not a spec with options.
 * @param scope - What a relative directory and a ref resolve against, what the export leaves out besides `.git` and
 *   `node_modules`, and the harnesses that remove hooks and agents.
 * @returns The subject. The caller must call its `dispose`.
 * @throws {UsageError} When the spec cannot be found, has an unknown or contradictory option, is a folder with no skill
 *   and no plugin manifest, leaves no skill under a `skills` option, or holds a link that leads outside it.
 */
export function resolveSubject(
  label: Label,
  given: string,
  scope: SubjectScope,
): Subject {
  const flag = flagOf(label, given, scope.named ?? false);
  const { spec, options, text } = parseSpec(given, scope.cwd);
  if (spec === "none") {
    if (text !== "") {
      throw new UsageError(
        `${flag}: "none" loads nothing, so it takes no options`,
      );
    }
    return baseline(label);
  }
  const source = locate(flag, spec, scope);
  requireStrippable({ options, flag, strippers: scope.strippers });
  const left = globsFor(
    { flag, root: source.dir, project: scope.root },
    scope.left ?? NO_EXCLUSIONS,
  );
  const ownName = path.basename(source.dir);
  const caseSkills = skillsInside(source.dir, scope.caseSkills ?? []);
  const exported = underFlag(flag, () =>
    exportSubject(
      { ...source, repoRoot: scope.root },
      { exclude: left, include: scope.left?.include ?? [], caseSkills },
    ),
  );
  try {
    return {
      ...shaped(exported, {
        scope,
        options,
        named: { source: source.dir, flag, ownName, spec, caseSkills },
      }),
      label,
      spec,
      options: text,
      rulesOption: options.rules ?? null,
      commit: source.commit,
      exported: exported.dir,
      sourceChanges: exported.sourceChanges,
      dispose: exported.dispose,
    };
  } catch (error) {
    exported.dispose();
    throw error;
  }
}

/**
 * Words the warning for a subject that changed on disk during the command.
 * @param paths - The changed paths, as the user would type them.
 * @returns The message, without the program's name.
 */
export const sourceChangedMessage = (paths: string[]): string =>
  `the subject changed during the run, and every run used it as it was at the start: ${paths.join(", ")}`;

/**
 * Finds what changed in the source directories of subjects since they were resolved.
 * @param subjects - The subjects of a command, after its last run.
 * @returns The changed paths, each as the user would type it: the subject as named, then the path inside it.
 */
export const changedAtSource = (subjects: Subject[]): string[] =>
  subjects.flatMap((subject) =>
    subject.sourceChanges().map((changed) => path.join(subject.spec, changed)),
  );

const KINDS = { plugin: "plugin", skills: "skills folder" };
const SHORT_HASH_LENGTH = 7;

/**
 * Says in one phrase what a subject is and where it came from, for the head of a report.
 * @param subject - A subject or its summary.
 * @returns For a git ref, the ref and its short commit hash. For a directory, its path.
 */
export function describeSubject(subject: SubjectSummary): string {
  if (!hasContent(subject)) return "no skills";
  const options = subject.options ? `, with ${subject.options}` : "";
  const source = subject.commit
    ? `\`${subject.spec}\` at ${subject.commit.slice(0, SHORT_HASH_LENGTH)}`
    : `directory \`${subject.dir}\` as it is on disk`;
  return `${KINDS[subject.kind]}, ${source}${options}`;
}
