import fs from "node:fs";
import path from "node:path";
import { byCodeUnit } from "../code-unit-order.js";
import { askGit } from "../git.js";
import { globToRegExp } from "../glob.js";
import { UsageError } from "../scope.js";
import { walkTree } from "../walk.js";

/** What a directory gives a subject. */
export interface SubjectFiles {
  /** The files and links, as sorted posix paths relative to the directory. */
  files: string[];
  /** What was passed over because git ignores it, or because it holds dependencies or secrets; each a file or a directory. */
  leftOut: string[];
}

/** What to take from a directory besides the files that git would ship. */
export interface Picks {
  /** Globs of files to take even when git ignores them: the config key `subjectInclude`. */
  include: readonly string[];
  /** The skills with cases, relative to the directory. One that git ignores is taken as it is on disk. */
  caseSkills: readonly string[];
}

// Never part of a subject, tracked or not, at any depth.
const NEVER = new Set([".git", "node_modules"]);
const CACHES = new Set([
  "__pycache__",
  ".mypy_cache",
  ".pytest_cache",
  ".ruff_cache",
  ".DS_Store",
]);
const DEPENDENCIES = new Set(["node_modules", ".venv", ".tox", ".nox"]);
const SECRETS = /^\.env(rc)?(\.(?!example$|sample$|template$).+)?$/;

const nameOf = (relative: string): string =>
  relative.slice(relative.lastIndexOf("/") + 1);

/**
 * Tells whether a path is a cache that no one would miss.
 * @param relative - A posix path.
 * @returns True for a tool's cache, `.DS_Store` and `.git`.
 */
export const isCache = (relative: string): boolean =>
  CACHES.has(nameOf(relative)) || nameOf(relative) === ".git";

/**
 * Tells whether an untracked path holds dependencies, a cache or secrets.
 * @param root - The directory that the path is relative to.
 * @param relative - A posix path.
 * @returns True for `.git`, `node_modules`, a virtual environment, a tool's cache, and `.env` and its like, but not
 *   for a template such as `.env.example`.
 */
export function isJunk(root: string, relative: string): boolean {
  const name = nameOf(relative);
  return (
    isCache(relative) ||
    DEPENDENCIES.has(name) ||
    SECRETS.test(name) ||
    fs.existsSync(path.join(root, relative, "pyvenv.cfg"))
  );
}

/**
 * Lists a path and the directories above it.
 * @param relative - A relative posix path.
 * @returns The topmost directory first, the path itself last.
 */
export const withParents = (relative: string): string[] =>
  relative
    .split("/")
    .map((_part, index, parts) => parts.slice(0, index + 1).join("/"));

/**
 * Widens a test of one path to everything below the paths it matches.
 * @param test - Tells a relative posix path that matches.
 * @returns Tells a path that matches or lies in a directory that does. It remembers its answers.
 */
export function orBelow(
  test: (relative: string) => boolean,
): (relative: string) => boolean {
  const known = new Map<string, boolean>();
  return (relative) =>
    withParents(relative).some((one) => {
      const answer = known.get(one) ?? test(one);
      known.set(one, answer);
      return answer;
    });
}

/**
 * Builds the test for the paths that globs name.
 * @param globs - Globs relative to a root, each matching a whole path. One that ends in `/**` also matches the
 *   directory itself.
 * @returns Tells a relative posix path that one of them matches.
 */
export function matchesAny(
  globs: readonly string[],
): (relative: string) => boolean {
  const matchers = globs.flatMap((glob) => {
    const whole = glob.replace(/\/+$/, "");
    const directory = whole.replace(/\/\*\*$/, "");
    return [whole, directory].map((each) => globToRegExp(each));
  });
  return (relative) => matchers.some((matcher) => matcher.test(relative));
}

/**
 * Lists a directory as it is on disk, without dependencies, caches and secrets.
 * @param root - The subject's directory.
 * @param from - The directory to list, relative to the root; "" for the root.
 * @param into - Receives what is found.
 */
function listDisk(root: string, from: string, into: SubjectFiles): void {
  walkTree(root, {
    from,
    visit: ({ relative, dirent }) => {
      if (isJunk(root, relative)) {
        into.leftOut.push(relative);
        return false;
      }
      if (!dirent.isDirectory()) into.files.push(relative);
      return undefined;
    },
  });
}

/**
 * Lists what git would ship of a directory: the tracked files that are on disk, and the untracked ones that it does
 * not ignore. A submodule is listed the same way. Outside a repository, and for a directory that git has nothing to
 * say about because it is ignored whole, the directory is listed as it is on disk.
 * @param root - The subject's directory.
 * @param from - The directory to list, relative to the root; "" for the root.
 * @param into - Receives what is found.
 * @throws {UsageError} When git refuses to answer.
 */
function listShipped(root: string, from: string, into: SubjectFiles): void {
  const at = path.join(root, from);
  const listed = (...args: string[]): string[] | null => {
    const answer = askGit(at, ["ls-files", "-z", ...args]);
    if (answer.kind === "failed") {
      throw new UsageError(`git cannot list ${at}: ${answer.message}`);
    }
    if (answer.kind !== "ok") return null;
    return answer.out
      .split("\0")
      .filter((one) => one !== "")
      .map((one) => path.posix.join(from, one));
  };
  const tracked = listed("-c");
  const untracked = listed("-o", "--exclude-standard");
  if (!tracked?.length && !untracked?.length) {
    listDisk(root, from, into);
    return;
  }
  for (const file of new Set(tracked)) {
    const entry = fs.lstatSync(path.join(root, file), {
      throwIfNoEntry: false,
    });
    if (entry?.isDirectory() === true) listFolder(root, file, into);
    else if (entry !== undefined) into.files.push(file);
  }
  const junk = new Map<string, boolean>();
  const junkAround = (file: string): string | undefined =>
    withParents(file).find((one) => {
      const known = junk.get(one) ?? isJunk(root, one);
      junk.set(one, known);
      return known;
    });
  for (const file of untracked ?? []) {
    // A trailing slash is a repository of its own, of which git would ship no file.
    const passed = file.endsWith("/") ? file.slice(0, -1) : junkAround(file);
    if (passed === undefined) into.files.push(file);
    else into.leftOut.push(passed);
  }
  const ignored = listed("-o", "-i", "--exclude-standard", "--directory") ?? [];
  into.leftOut.push(...ignored.map((one) => one.replace(/\/$/, "")));
}

/**
 * Lists a directory inside the subject that git does not list with the rest.
 * @param root - The subject's directory.
 * @param from - The directory, relative to the root.
 * @param into - Receives what is found, by git's rules when the directory is a repository of its own.
 */
function listFolder(root: string, from: string, into: SubjectFiles): void {
  if (fs.existsSync(path.join(root, from, ".git")))
    listShipped(root, from, into);
  else listDisk(root, from, into);
}

/**
 * Lists the files that globs name, whatever git says about them.
 * @param root - The subject's directory.
 * @param globs - Globs relative to the root; one that names a directory names all of it.
 * @returns The files and links, without those below a `.git`.
 */
function listNamed(root: string, globs: readonly string[]): string[] {
  if (globs.length === 0) return [];
  const named = orBelow(matchesAny(globs));
  const found: string[] = [];
  walkTree(root, {
    skip: (relative) => nameOf(relative) === ".git",
    visit: ({ relative, dirent }) => {
      if (!dirent.isDirectory() && named(relative)) found.push(relative);
      return undefined;
    },
  });
  return found;
}

/**
 * Lists the files of a directory that a subject is made of. Copying, hashing, the check of links and the watch for
 * changes all use this one list.
 * @param root - The subject's directory.
 * @param picks - What to take besides the files that git would ship.
 * @returns The files, and what was passed over.
 * @throws {UsageError} When git refuses to answer.
 */
export function filesOf(root: string, picks: Picks): SubjectFiles {
  const all: SubjectFiles = { files: [], leftOut: [] };
  listShipped(root, "", all);
  const holds = (folder: string): boolean =>
    folder === "." || all.files.some((file) => file.startsWith(`${folder}/`));
  for (const skill of picks.caseSkills) {
    if (skill === "" || holds(skill)) continue;
    const beside = path.posix.dirname(skill);
    const folder = holds(beside) ? skill : beside;
    listFolder(root, folder, all);
    all.leftOut = all.leftOut.filter(
      (one) => !`${folder}/`.startsWith(`${one}/`),
    );
  }
  return settled(root, all, picks.include);
}

/**
 * Lists the files of an unpacked commit that a subject is made of.
 * @param root - The directory that the commit was unpacked into.
 * @param include - Globs of files to take that are left out otherwise.
 * @returns The files; nothing counts as passed over, because the commit ships what it holds.
 */
export function filesOfCommit(
  root: string,
  include: readonly string[],
): string[] {
  const files: string[] = [];
  walkTree(root, {
    visit: ({ relative, dirent }) => {
      if (!dirent.isDirectory()) files.push(relative);
      return undefined;
    },
  });
  return settled(root, { files, leftOut: [] }, include).files;
}

/**
 * Finishes a list: takes out `.git` and `node_modules`, and adds what the globs name.
 * @param root - The subject's directory.
 * @param listed - What was listed so far.
 * @param include - The globs.
 * @returns The sorted lists, each path once.
 */
function settled(
  root: string,
  listed: SubjectFiles,
  include: readonly string[],
): SubjectFiles {
  const never = orBelow((relative) => NEVER.has(nameOf(relative)));
  const named = listNamed(root, include);
  const within = (dir: string): boolean =>
    named.some((file) => file === dir || file.startsWith(`${dir}/`));
  const unique = (paths: string[]): string[] =>
    [...new Set(paths)].sort(byCodeUnit);
  const passedOver = unique(listed.leftOut.filter((one) => !within(one)));
  const below = orBelow((relative) => passedOver.includes(relative));
  return {
    files: unique([...listed.files.filter((file) => !never(file)), ...named]),
    leftOut: passedOver.filter((one) => !below(path.posix.dirname(one))),
  };
}
