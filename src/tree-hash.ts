import fs from "node:fs";
import path from "node:path";
import { sha256, snapshot } from "./snapshot.js";

export { sha256 };

/**
 * Writes a value as JSON with the keys of every object in sorted order, so equal values give equal text.
 * @param value - Anything `JSON.stringify` takes.
 * @returns The JSON text.
 */
export const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, each: unknown) =>
    each !== null && typeof each === "object" && !Array.isArray(each)
      ? Object.fromEntries(
          Object.entries(each).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)),
        )
      : each,
  );

const OWNER_MAY_EXECUTE = 0o100;

/**
 * Hashes the content of a directory: its sorted relative paths, the bytes of each file, and whether it may be
 * executed, which is the one permission that git keeps too. A link is hashed by its target text and never followed.
 * @param dir - The directory.
 * @returns The sha256 in hex.
 */
export const hashTree = (dir: string): string =>
  sha256(
    canonical(
      Object.fromEntries(
        [...snapshot(dir)].map(([relative, hash]) => {
          const entry = fs.lstatSync(path.join(dir, relative));
          const runs = entry.isFile() && (entry.mode & OWNER_MAY_EXECUTE) !== 0;
          return [relative, runs ? `${hash}+x` : hash];
        }),
      ),
    ),
  );
