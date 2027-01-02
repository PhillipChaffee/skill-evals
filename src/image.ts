import fs from "node:fs";
import path from "node:path";
import { walkTree } from "./walk.js";

/** One file or link of an image. */
type Entry = { bytes: Uint8Array; mode: number } | { target: string };

/** The files and links of a directory, held in memory, by relative posix path. */
export type Image = ReadonlyMap<string, Entry>;

const PERMISSIONS = 0o777;

/**
 * Reads a directory into memory, so that nothing of it has to stay on disk where an agent could read it.
 * @param dir - The directory, which holds only files, links and directories.
 * @returns The image. A directory with nothing in it is not part of it.
 */
export function imageOf(dir: string): Image {
  const image = new Map<string, Entry>();
  walkTree(dir, {
    visit: ({ relative, file, dirent }) => {
      if (dirent.isSymbolicLink()) {
        image.set(relative, { target: fs.readlinkSync(file) });
      } else if (!dirent.isDirectory()) {
        const mode = fs.statSync(file).mode & PERMISSIONS;
        image.set(relative, { bytes: fs.readFileSync(file), mode });
      }
      return undefined;
    },
  });
  return image;
}

/**
 * Writes an image to disk.
 * @param image - What to write.
 * @param dir - An empty directory.
 */
export function writeImage(image: Image, dir: string): void {
  for (const [relative, entry] of image) {
    const file = path.join(dir, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if ("target" in entry) fs.symlinkSync(entry.target, file);
    else {
      fs.writeFileSync(file, entry.bytes);
      fs.chmodSync(file, entry.mode);
    }
  }
}
