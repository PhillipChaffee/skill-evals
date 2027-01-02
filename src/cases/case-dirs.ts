import fs from "node:fs";
import path from "node:path";
import { isCaseDir, isSkippedName } from "../discover.js";
import { loginPaths } from "../harnesses/harness.js";
import { HARNESSES } from "../harnesses/index.js";
import { requireLinksInside } from "../isolate.js";
import { isWithin } from "../paths.js";
import { UsageError, messageOf } from "../scope.js";
import { walkTree } from "../walk.js";

/**
 * Finds a case's `workspace/` folder, and makes sure that no link in it can reach outside it.
 * @param dir - Where the folder would be.
 * @param file - The case file, for an error message.
 * @returns The folder, or null when there is none.
 * @throws {UsageError} Naming the first link whose target is absolute or leads outside the folder: a copy keeps links
 *   as they are, so the agent could write into the case through it.
 */
export function workspaceOf(dir: string, file: string): string | null {
  if (!fs.existsSync(dir)) return null;
  requireOwnLinks(dir, file, "workspace");
  return dir;
}

/**
 * Makes sure that a case takes nothing from outside the cases directory. The approval hashes that directory and a link
 * by its text, so a prompt or a script that a link finds elsewhere could change without a question.
 * @param dir - The case's directory.
 * @param root - The cases directory.
 * @throws {UsageError} Naming the first entry of the case that is a link out of the cases directory.
 */
export function requireOwnEntries(dir: string, root: string): void {
  const within = fs.realpathSync.native(root);
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (!entry.isSymbolicLink() || !fs.existsSync(file)) continue;
    if (isWithin(within, fs.realpathSync.native(file))) continue;
    throw new UsageError(
      `${entry.name}: must stay inside the cases directory, which is all that your approval covers, and it is a link to ${fs.readlinkSync(file)}; copy it in`,
    );
  }
}

/**
 * Finds a case's `grader/` folder.
 * @param dir - The case's directory.
 * @param file - The case file, for an error message.
 * @returns The folder, or null when there is none.
 * @throws {UsageError} When `workspace/` holds a `grader/` folder (the agent would start with the held-out files),
 *   `grader` is not a directory, or a link in it leaves it.
 */
export function graderOf(dir: string, file: string): string | null {
  if (fs.existsSync(path.join(dir, "workspace", "grader"))) {
    throw new UsageError(
      `${file}: workspace/grader would give the agent the held-out files; move it beside prompt.md`,
    );
  }
  const grader = path.join(dir, "grader");
  if (!fs.existsSync(grader)) return null;
  if (!fs.statSync(grader).isDirectory()) {
    throw new UsageError(`${file}: grader must be a directory`);
  }
  requireOwnLinks(grader, file, "grader");
  return grader;
}

/**
 * Makes sure that no link of a directory that a run copies leads out of it.
 * @param dir - The directory.
 * @param file - The case file, for an error message.
 * @param label - The directory as the case names it, which starts the path in the message.
 * @throws {UsageError} Naming the first link whose target is absolute or leads outside the directory.
 */
function requireOwnLinks(dir: string, file: string, label: string): void {
  try {
    requireLinksInside(dir, `the ${path.basename(label)}`);
  } catch (error) {
    throw new UsageError(`${file}: ${label}/${messageOf(error)}`);
  }
}

/**
 * Finds a case's `fixture/` folder: the files that setup steps use, which the agent never sees.
 * @param dir - The case's directory.
 * @param file - The case file, for an error message.
 * @returns The folder, or null when there is none.
 * @throws {UsageError} When `fixture` is not a directory, or a link in it leaves it.
 */
export function fixtureOf(dir: string, file: string): string | null {
  const fixture = path.join(dir, "fixture");
  if (!fs.existsSync(fixture)) return null;
  if (!fs.statSync(fixture).isDirectory()) {
    throw new UsageError(`${file}: fixture must be a directory`);
  }
  requireOwnLinks(fixture, file, "fixture");
  return fixture;
}

/**
 * Tells whether discovery would treat a directory as a case: it holds `case.json` or `prompt.md`, no directory from
 * the cases directory down to it starts with `_`, and none of those above it is a case, because nothing under a case
 * is searched.
 * @param dir - The real path of a directory inside the cases directory.
 * @param root - The real path of the cases directory.
 * @returns True when it is a case.
 */
function isRealCase(dir: string, root: string): boolean {
  const names = path.relative(root, dir).split(path.sep);
  if (names[0] === "" || names.some(isSkippedName)) {
    return false;
  }
  const above = names
    .slice(0, -1)
    .map((_, index) => path.join(root, ...names.slice(0, index + 1)));
  return isCaseDir(dir) && !above.some(isCaseDir);
}

const OUTSIDE_CASES = "is outside the cases directory";

/**
 * Tells whether an existing path is a symbolic link, without following it.
 * @param file - The path to inspect.
 * @returns True when `lstatSync` succeeds and reports a symbolic link.
 */
function isSymlink(file: string): boolean {
  try {
    return fs.lstatSync(file).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * Rejects any symbolic link component below the cases root along either the resolved path or the raw path segments.
 * @param where - The case directory and the cases root.
 * @param where.dir - The case's directory.
 * @param where.root - The cases directory.
 * @param named - The relative path as written in the case file.
 * @param fail - Builds the error for a rejected path.
 * @throws {UsageError} When any component below the cases root is a symbolic link.
 */
function requireNoSymlinkBelow(
  where: { dir: string; root: string },
  named: string,
  fail: (problem: string) => UsageError,
): void {
  const absRoot = path.resolve(where.root);
  const resolved = path.resolve(where.dir, named);
  const linkProblem = "uses a symbolic link; links are not followed";
  if (isWithin(absRoot, resolved)) {
    let current = absRoot;
    for (const part of path.relative(absRoot, resolved).split(path.sep)) {
      current = path.join(current, part);
      if (isSymlink(current)) throw fail(linkProblem);
    }
  }
  let step = path.resolve(where.dir);
  for (const segment of named.split(/[\\/]+/)) {
    if (segment === "" || segment === ".") continue;
    step = path.resolve(step, segment);
    if (isWithin(absRoot, step) && isSymlink(step)) throw fail(linkProblem);
  }
}

/**
 * Tells whether copying a directory into a run would hand the agent a case's own files: the directory is a case
 * folder, holds one, or is a case's `grader/` or `fixture/` folder or inside one.
 * @param real - The real path of the directory.
 * @param root - The real path of the cases directory.
 * @param caseDir - The real path of the requesting case directory, if it exists on disk.
 * @returns True when it would.
 */
function exposesCase(
  real: string,
  root: string,
  caseDir: string | undefined,
): boolean {
  const isCase = (dir: string): boolean =>
    dir === caseDir || isRealCase(dir, root);
  const chain = real
    .split(path.sep)
    .map(
      (_, index, parts) => parts.slice(0, index + 1).join(path.sep) || path.sep,
    );
  const inside = chain.some(
    (each) =>
      ["grader", "fixture"].includes(path.basename(each)) &&
      isCase(path.dirname(each)),
  );
  let holds = isCase(real);
  walkTree(real, {
    visit: ({ file, dirent }) => {
      holds ||= dirent.isDirectory() && isCase(file);
      return undefined;
    },
  });
  return inside || holds;
}

/**
 * Finds the directory that a key of a case file names, and checks it.
 * @param key - The key, for the messages.
 * @param named - The path as written, which is relative to the case's directory.
 * @param where - The case file, and the directory that the path must stay inside.
 * @param where.file - The case file, for an error message.
 * @param where.inside - The directory the path must resolve inside, without being it.
 * @param where.from - What the path is relative to.
 * @param where.outside - The words of the error for a path that leaves `inside`.
 * @param where.root - The cases directory.
 * @returns The absolute path of an existing directory whose links stay inside it.
 * @throws {UsageError} When the path leaves `inside`, does not exist, is no directory, or holds a link that leaves it.
 */
function directoryNamed(
  key: string,
  named: string,
  where: {
    file: string;
    inside: string;
    from: string;
    outside: string;
    root: string;
  },
): string {
  const resolved = path.resolve(where.from, named);
  const fail = (problem: string): UsageError =>
    new UsageError(`${where.file}: ${key}: ${named} ${problem}`);
  if (!isWithin(where.inside, resolved)) throw fail(where.outside);
  if (!fs.existsSync(resolved)) throw fail("does not exist");
  if (
    !isWithin(
      fs.realpathSync.native(where.inside),
      fs.realpathSync.native(resolved),
    )
  ) {
    throw fail(where.outside);
  }
  if (!fs.statSync(resolved).isDirectory()) throw fail("is not a directory");
  const realFrom = fs.existsSync(where.from)
    ? fs.realpathSync.native(where.from)
    : undefined;
  if (
    exposesCase(
      fs.realpathSync.native(resolved),
      fs.realpathSync.native(where.root),
      realFrom,
    )
  ) {
    throw fail(
      "would copy a case folder, or a grader/ or fixture/ folder, into the run",
    );
  }
  requireOwnLinks(resolved, where.file, named);
  return resolved;
}

/**
 * Finds the shared fixture directories that a case layers into its workspace.
 * @param where - The case's directory, its case file for an error message, and the cases directory, which every
 *   fixture must stay inside.
 * @param where.dir - The case's directory.
 * @param where.file - The case file.
 * @param where.root - The cases directory.
 * @param names - The `fixtures` of the case file, relative to the case's directory; absent when the key is.
 * @returns The directories, in order.
 * @throws {UsageError} When one leaves the cases directory, does not exist, is no directory, or holds a link that
 *   leaves it.
 */
export function fixturesOf(
  where: { dir: string; file: string; root: string },
  names: string[] | undefined,
): string[] {
  const { dir, file, root } = where;
  return (names ?? []).map((named) =>
    directoryNamed("fixtures", named, {
      file,
      from: dir,
      inside: root,
      root,
      outside: OUTSIDE_CASES,
    }),
  );
}

/**
 * Resolves and validates one server directory referenced by a case's `mcp` list.
 * @param where - The case's directory, its case file for messages, and the cases directory.
 * @param where.dir - The case's directory.
 * @param where.file - The case file.
 * @param where.root - The cases directory.
 * @param named - One entry from `mcp`, relative to the case's directory.
 * @returns The absolute directory path and its root-relative path with `/` separators.
 * @throws {UsageError} When the path is empty, absolute, outside the cases directory, uses a symbolic link below the
 *   cases root, does not exist, is not a directory, exposes a case or held-out directory, or holds an escaping link.
 */
export function mcpDirectoryOf(
  where: { dir: string; file: string; root: string },
  named: string,
): { dir: string; relative: string } {
  const { dir, file, root } = where;
  const fail = (problem: string): UsageError =>
    new UsageError(`${file}: mcp: ${named} ${problem}`);
  if (named.trim() === "") {
    throw new UsageError(
      `${file}: mcp: server directory path must be a non-empty relative path`,
    );
  }
  if (path.isAbsolute(named)) {
    throw fail("must be a relative path, not an absolute path");
  }
  if (!isWithin(path.resolve(root), path.resolve(dir, named))) {
    throw fail(OUTSIDE_CASES);
  }
  requireNoSymlinkBelow(where, named, fail);
  const resolved = directoryNamed("mcp", named, {
    file,
    from: dir,
    inside: root,
    root,
    outside: OUTSIDE_CASES,
  });
  const relative = path
    .relative(fs.realpathSync.native(root), fs.realpathSync.native(resolved))
    .split(path.sep)
    .join("/");
  return { dir: resolved, relative };
}

/**
 * Finds the directory that is copied into the run's throwaway home.
 * @param where - The case's directory, its case file for an error message, and the cases directory.
 * @param where.dir - The case's directory.
 * @param where.file - The case file.
 * @param where.root - The cases directory.
 * @param name - The `home` of the case file, relative to the case's directory; absent when the key is.
 * @returns The directory, or null when the case has no `home`.
 * @throws {UsageError} When it leaves the case's directory, does not exist, is no directory, holds a link that leaves
 *   it, or holds a file at the path of a harness's login file.
 */
export function homeOf(
  where: { dir: string; file: string; root: string },
  name: string | undefined,
): string | null {
  if (name === undefined) return null;
  const { dir, file, root } = where;
  const home = directoryNamed("home", name, {
    file,
    from: dir,
    inside: dir,
    root,
    outside: "must stay inside the case",
  });
  const logins = new Map(
    HARNESSES.flatMap((harness) =>
      loginPaths(harness).map((login) => [login, harness.id] as const),
    ),
  );
  walkTree(home, {
    visit: ({ relative }) => {
      const owner = logins.get(relative);
      if (owner !== undefined) {
        throw new UsageError(
          `${file}: home/${relative} is a login file of ${owner}; a case may not hold one`,
        );
      }
      return undefined;
    },
  });
  return home;
}
