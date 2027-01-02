import { askGit } from "../git.js";
import { UsageError } from "../scope.js";
import { parseNamed, requireNamed } from "../subject/subject-labels.js";
import type { Project } from "../project.js";

/** The subjects of a command, as `evaluate` takes them. */
export interface SubjectArgs {
  subjects: string[];
  /** The labels of `--subjects`; absent for the default labels. */
  labels?: string[];
  /** True when no flag named the baseline: a default branch that has no skill yet then stands for no skill. */
  defaultBase?: boolean;
}

/**
 * Finds what a comparison starts from when no flag says: the repository's default branch.
 * @param project - Where to look for branches.
 * @returns The branch that the remote calls its default, as a local branch when there is one; else `main` or `master`,
 *   local before remote; else, without a remote, the only local branch. "none", with a line that says why, outside a repository and in one
 *   with no commit.
 * @throws {UsageError} When the repository has commits and no branch stands out.
 */
function defaultBase(project: Pick<Project, "root" | "isGitRepo">): string {
  const ask = (...args: string[]): string | null => {
    const answer = askGit(project.root, args);
    return answer.kind === "ok" ? answer.out.trim() : null;
  };
  const isCommit = (ref: string): boolean =>
    ask("rev-parse", "--verify", "--quiet", `${ref}^{commit}`) !== null;
  if (!project.isGitRepo || !isCommit("HEAD")) {
    const why = project.isGitRepo
      ? "the repository has no commit yet"
      : `${project.root} is not in a git repository`;
    console.error(
      `skill-evals: ${why}, so A is no skill (--a none); name another version with --a`,
    );
    return "none";
  }
  const remote = ask(
    "symbolic-ref",
    "--quiet",
    "--short",
    "refs/remotes/origin/HEAD",
  );
  const names = [remote?.replace(/^origin\//, ""), "main", "master"];
  // With a remote, one branch says nothing: a clone of a feature branch alone has no other, and would be compared with
  // itself. Without one, the only branch is where the work starts, whatever it is called.
  const locals =
    ask("remote") === ""
      ? (
          ask("for-each-ref", "--format=%(refname:short)", "refs/heads") ?? ""
        ).split("\n")
      : [];
  const found = names
    .filter((name) => name !== undefined)
    .flatMap((name) => [name, `origin/${name}`])
    .concat(locals.length === 1 ? locals : [])
    .find((ref) => ref !== "" && isCommit(ref));
  if (found === undefined) {
    throw new UsageError(
      "no default branch was found to compare with: pass --a <branch, commit or directory>, or --a none to compare with no skill; in a clone of one branch, fetch the default branch first, as actions/checkout does with fetch-depth: 0",
    );
  }
  return found;
}

/**
 * Turns the subject flags of a command into the subjects that `evaluate` runs.
 * @param given - `--a`, `--b`, `--subject` and `--subjects`, as typed.
 * @param given.a - The baseline of a comparison of two.
 * @param given.b - The change of a comparison of two.
 * @param given.subject - The one subject of a command that scores one.
 * @param given.subjects - `name=spec,name=spec,...`.
 * @param project - Where the default subject is.
 * @param scoresOne - True for a command that scores one subject when no flag says otherwise, as `plan` does.
 * @returns With `--subjects`, its specs and labels. Else the one subject, when `--a` and `--b` are both absent and
 *   `--subject` is given or the command scores one; else the default branch and the project's working tree.
 * @throws {UsageError} When `--subjects` comes with `--a`, `--b` or `--subject`, or is not 2 to 8 `label=spec` pairs
 *   with distinct labels.
 */
export function subjectsOf(
  given: {
    a?: string | undefined;
    b?: string | undefined;
    subject?: string | undefined;
    subjects?: string | undefined;
  },
  project: Pick<Project, "root" | "isGitRepo">,
  scoresOne = false,
): SubjectArgs {
  const { a, b, subject, subjects } = given;
  if (subjects !== undefined) {
    if (a !== undefined || b !== undefined || subject !== undefined) {
      throw new UsageError(
        "--subjects names every subject: it cannot be combined with --a, --b or --subject",
      );
    }
    const named = requireNamed(parseNamed(subjects));
    return {
      subjects: named.map((one) => one.spec),
      labels: named.map((one) => one.label),
    };
  }
  if (
    a === undefined &&
    b === undefined &&
    (scoresOne || subject !== undefined)
  ) {
    return { subjects: [subject ?? project.root] };
  }
  const change = b ?? project.root;
  return a === undefined
    ? { subjects: [defaultBase(project), change], defaultBase: true }
    : { subjects: [a, change] };
}
