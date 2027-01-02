import fs from "node:fs";
import path from "node:path";
import { leaves } from "../paths.js";
import { walkTree } from "../walk.js";
import { withParents } from "./subject-files.js";

/**
 * Finds the first link on the way to a path, the path itself included.
 * @param root - The export of the subject.
 * @param relative - A relative posix path.
 * @returns The link; undefined when every part is a real directory or file, or is missing.
 */
const firstLink = (root: string, relative: string): string | undefined =>
  withParents(relative).find(
    (one) =>
      fs
        .lstatSync(path.join(root, one), { throwIfNoEntry: false })
        ?.isSymbolicLink() === true,
  );

/**
 * Lists what a path needs besides itself.
 * @param root - The export of the subject.
 * @param one - A relative posix path; "." for the root.
 * @returns For a directory, every link in it. For a path that goes through a link, the link's own target and the real
 *   path. Paths that lead out of the export are not here; the check of links refuses those.
 */
function needsOf(root: string, one: string): string[] {
  const link = firstLink(root, one);
  const file = path.join(root, one);
  if (link === undefined) {
    const links: string[] = [];
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    if (stat?.isDirectory() !== true) return [];
    walkTree(root, {
      from: one === "." ? "" : one,
      visit: ({ relative, dirent }) => {
        if (dirent.isSymbolicLink()) links.push(relative);
        return undefined;
      },
    });
    return links;
  }
  const said =
    link === one
      ? [path.posix.join(path.posix.dirname(one), fs.readlinkSync(file))]
      : [];
  const real = fs.existsSync(file)
    ? [
        path.relative(
          fs.realpathSync.native(root),
          fs.realpathSync.native(file),
        ),
      ]
    : [];
  return [...said, ...real].filter((each) => !leaves(each));
}

/**
 * Finds the paths that a skill cannot do without: itself, and everything that its links lead to inside the subject.
 * @param root - The export of the subject.
 * @param wanted - The skills and the rules, as relative posix paths; "" for the root.
 * @returns Tells a relative posix path that is one of them or lies below one.
 */
export function keptPaths(
  root: string,
  wanted: readonly string[],
): (relative: string) => boolean {
  const kept = new Set<string>();
  const queue = [...wanted];
  for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
    const one = path.posix.normalize(next).replace(/\/$/, "");
    if (kept.has(one)) continue;
    kept.add(one);
    // A skills folder that links to another one: the link stays, and the real folder is next in the queue.
    const link = firstLink(root, one);
    if (link !== undefined) kept.add(link);
    queue.push(...needsOf(root, one));
  }
  return kept.has(".")
    ? () => true
    : (relative) => withParents(relative).some((one) => kept.has(one));
}
