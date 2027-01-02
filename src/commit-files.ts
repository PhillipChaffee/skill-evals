import fs from "node:fs";
import path from "node:path";
import { askGit } from "./git.js";
import { UsageError, tempDir } from "./scope.js";

/** A repository that holds a commit to write. */
interface Repository {
  /** Where git is started, for a command that needs no working tree. */
  gitDir: string;
  /** The checkout of the repository, where its submodules are; it may be gone. */
  at: string;
}

/** What one commit says about a submodule. */
interface Submodule {
  /** Its relative posix path. */
  path: string;
  /** The full hash of its own commit. */
  commit: string;
}

// A checkout that no setting of the user's own one changes: no hook runs, and no sparse checkout leaves files out.
const PLAIN = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.sparseCheckout=false",
];

/**
 * Names a repository to git by its own directory. A working tree is named as well, because the one that the directory
 * of a submodule points to can be gone, which git takes for an error.
 * @param gitDir - The repository.
 * @returns The options that go before a git command that only reads commits.
 */
const inside = (gitDir: string): string[] => [
  `--git-dir=${gitDir}`,
  `--work-tree=${gitDir}`,
];

/**
 * Runs git and wants an answer.
 * @param dir - Where git is started.
 * @param args - The git command and its arguments.
 * @param env - Variables to add to the environment.
 * @returns What git printed.
 * @throws {UsageError} When git is missing or refuses.
 */
function git(
  dir: string,
  args: string[],
  env: Record<string, string> = {},
): string {
  const answer = askGit(dir, args, env);
  if (answer.kind === "ok") return answer.out;
  if (answer.kind === "missing") {
    throw new UsageError(
      "git is needed to export a git ref and was not found on PATH; install it, or pass a directory",
    );
  }
  throw new UsageError(
    `git cannot export the commit: ${answer.kind === "failed" ? answer.message : `${dir} is not in a repository`}`,
  );
}

/**
 * Lists the submodules of a commit.
 * @param gitDir - The repository.
 * @param commit - The full hash.
 * @returns Each submodule directly in it.
 */
const submodulesOf = (gitDir: string, commit: string): Submodule[] =>
  git(gitDir, [...inside(gitDir), "ls-tree", "-r", "-z", commit])
    .split("\0")
    .flatMap((entry) => {
      const found = /^160000 commit ([0-9a-f]+)\t(.+)$/s.exec(entry);
      return found?.[1] !== undefined && found[2] !== undefined
        ? [{ commit: found[1], path: found[2] }]
        : [];
    });

/**
 * Finds the repository of a submodule: the one that is checked out at its path, else the one that git keeps from an
 * earlier checkout.
 * @param parent - The repository that holds the submodule.
 * @param submodule - Its path and its commit.
 * @returns The repository; undefined when none on this machine has the commit.
 */
function repositoryOf(
  parent: Repository,
  submodule: Submodule,
): Repository | undefined {
  const at = path.join(parent.at, submodule.path);
  const checkedOut = fs.existsSync(path.join(at, ".git"))
    ? askGit(at, ["rev-parse", "--absolute-git-dir"])
    : null;
  return [
    ...(checkedOut?.kind === "ok" ? [checkedOut.out.trimEnd()] : []),
    path.join(parent.gitDir, "modules", submodule.path),
  ]
    .filter((gitDir) => fs.existsSync(gitDir))
    .map((gitDir) => ({ gitDir, at }))
    .find(
      ({ gitDir }) =>
        askGit(gitDir, [
          ...inside(gitDir),
          "cat-file",
          "-e",
          `${submodule.commit}^{commit}`,
        ]).kind === "ok",
    );
}

/**
 * Writes the files of a commit into a directory as a checkout would: every tracked file, with the line endings and
 * filters of a checkout, and the files of its submodules. So a commit that is checked out compares as equal to
 * itself. `git archive` would leave out what `export-ignore` marks, rewrite what `export-subst` marks, and write a
 * submodule as an empty directory.
 * @param repository - Where the commit is.
 * @param commit - The full hash.
 * @param into - Where its top folder goes.
 * @returns The submodules whose commit is not on this machine, as paths relative to `into`.
 * @throws {UsageError} When git is missing or fails.
 */
function writeFiles(
  repository: Repository,
  commit: string,
  into: string,
): string[] {
  const scratch = tempDir("kit-");
  const { gitDir } = repository;
  try {
    const env = { GIT_INDEX_FILE: path.join(scratch.dir, "index") };
    const plain = [...PLAIN, `--git-dir=${gitDir}`, `--work-tree=${into}`];
    git(gitDir, [...plain, "read-tree", commit], env);
    git(gitDir, [...plain, "checkout-index", "--all", "--force"], env);
  } finally {
    scratch.dispose();
  }
  return submodulesOf(gitDir, commit).flatMap((submodule) => {
    const found = repositoryOf(repository, submodule);
    if (found === undefined) return [submodule.path];
    const below = path.join(into, submodule.path);
    fs.mkdirSync(below, { recursive: true });
    return writeFiles(found, submodule.commit, below).map((missing) =>
      path.posix.join(submodule.path, missing),
    );
  });
}

/**
 * Writes the files of a commit of the project into a directory, those of its submodules included.
 * @param repoRoot - The project's checkout.
 * @param commit - The full hash.
 * @param into - Where its top folder goes, empty.
 * @returns The submodules whose commit is not on this machine, as relative posix paths; their files are missing.
 * @throws {UsageError} When git is missing or fails.
 */
export const writeCommit = (
  repoRoot: string,
  commit: string,
  into: string,
): string[] =>
  writeFiles(
    {
      gitDir: git(repoRoot, ["rev-parse", "--absolute-git-dir"]).trimEnd(),
      at: repoRoot,
    },
    commit,
    into,
  );
