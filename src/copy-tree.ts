import fs from "node:fs";

/**
 * Copies a directory's content into another, keeping links inside it as they are; a file that exists is overwritten.
 * @param from - The source directory, which may be a link to it.
 * @param to - The target directory, which exists.
 */
export function copyTree(from: string, to: string): void {
  // Given a link as its source, cpSync copies the link itself, onto `to`.
  fs.cpSync(fs.realpathSync.native(from), to, {
    recursive: true,
    verbatimSymlinks: true,
  });
}
