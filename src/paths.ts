import fs from "node:fs";
import path from "node:path";

/**
 * Tells whether a relative path leads out of the folder it is relative to. A part that only starts with two dots, such
 * as `..cache`, is a child, not the parent.
 * @param relative - The result of `path.relative`.
 * @returns True when it climbs out of the folder or is on another drive.
 */
export const leaves = (relative: string): boolean =>
  relative === ".." ||
  relative.startsWith(`..${path.sep}`) ||
  path.isAbsolute(relative);

/**
 * Tells whether a path lies strictly below a root directory, without being the root itself.
 * @param root - The containing directory.
 * @param target - The path to check.
 * @returns True when `target` is strictly inside `root`.
 */
export function isWithin(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative !== "" && !leaves(relative);
}

/**
 * Tells whether a path is a root directory or lies below it.
 * @param root - The containing directory.
 * @param target - The path to check.
 * @returns True when `target` is `root` or is inside it.
 */
export const isSameOrWithin = (root: string, target: string): boolean =>
  !leaves(path.relative(root, target));

/**
 * Resolves the links of a path.
 * @param file - A path, or nothing.
 * @returns Its real path; null when it does not exist.
 */
export function realOrNull(file: string | undefined): string | null {
  try {
    return file ? fs.realpathSync.native(file) : null;
  } catch {
    return null;
  }
}

/**
 * Resolves the links of a path, even when its last parts do not exist yet.
 * @param target - A path.
 * @returns The real path of its deepest existing ancestor, with the rest appended.
 */
export function realDeepest(target: string): string {
  const absolute = path.resolve(target);
  const real = realOrNull(absolute);
  if (real !== null) return real;
  const parent = path.dirname(absolute);
  return parent === absolute
    ? absolute
    : path.join(realDeepest(parent), path.basename(absolute));
}

/**
 * Tells whether anything is at a path, a link to nothing included.
 * @param file - The path.
 * @returns True when the path is a file, a directory or a link; a link is not followed, so a dangling one counts.
 */
export function present(file: string): boolean {
  try {
    fs.lstatSync(file);
    return true;
  } catch {
    return false;
  }
}
