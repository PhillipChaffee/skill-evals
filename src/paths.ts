import fs from "node:fs";
import path from "node:path";

/**
 * Tells whether a path lies strictly below a root directory, without being the root itself.
 * @param root - The containing directory.
 * @param target - The path to check.
 * @returns True when `target` is strictly inside `root`.
 */
export function isWithin(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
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
