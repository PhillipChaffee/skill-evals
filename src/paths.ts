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
