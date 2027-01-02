import { spawnSync } from "node:child_process";

/** What git said to a question about a directory. */
export type GitAnswer =
  | { kind: "ok"; out: string }
  /** The directory is in no working tree. */
  | { kind: "outside" }
  /** There is no `git` on `PATH`. */
  | { kind: "missing" }
  /** Git refused, in its own words, as it does for a repository that another user owns. */
  | { kind: "failed"; message: string };

const OUTSIDE = /not a git repository \(or any|must be run in a work tree/;

/**
 * Asks git about a directory.
 * @param dir - The directory, which git is started in.
 * @param args - The git command and its arguments.
 * @param env - Variables to add to the environment. Default: none.
 * @returns The answer. A refusal is told apart from a directory that is in no repository, so that no caller takes one
 *   for the other.
 */
export function askGit(
  dir: string,
  args: string[],
  env: Record<string, string> = {},
): GitAnswer {
  const ran = spawnSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C", ...env },
    maxBuffer: Infinity,
  });
  if (ran.error) {
    return (ran.error as NodeJS.ErrnoException).code === "ENOENT"
      ? { kind: "missing" }
      : { kind: "failed", message: ran.error.message };
  }
  if (ran.status === 0) return { kind: "ok", out: ran.stdout };
  return OUTSIDE.test(ran.stderr)
    ? { kind: "outside" }
    : { kind: "failed", message: ran.stderr.trim() };
}
