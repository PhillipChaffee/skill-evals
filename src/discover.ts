import fs from "node:fs";
import path from "node:path";
import { clean } from "./show-text.js";
import { nameProblem } from "./cases/case-id.js";
import type { EvalEntry } from "./cases/evals-file.js";
import { entriesOf } from "./cases/evals-file.js";
import { UsageError } from "./scope.js";

/** A case that is a directory. */
export interface FoundDir {
  /** The path of the directory below the cases directory, with `/`. */
  id: string;
  dir: string;
  entry?: never;
}

/** One case that discovery found: a directory, or an entry of the skill's `evals.json`. */
export type Found = FoundDir | { id: string; entry: EvalEntry; dir?: never };

/**
 * Tells whether a directory holds the files of a case.
 * @param dir - The directory.
 * @returns True when it holds `prompt.md` or `case.json`.
 */
export const isCaseDir = (dir: string): boolean =>
  ["prompt.md", "case.json"].some((name) =>
    fs.existsSync(path.join(dir, name)),
  );

/**
 * Tells whether discovery skips a directory by its name, with all it holds.
 * @param name - The directory's name.
 * @returns True for a name that starts with `_`.
 */
export const isSkippedName = (name: string): boolean => name.startsWith("_");

/**
 * Finds the case directories under a directory, at any depth, and the entries of the `evals.json` in it. A directory is a
 * case when it holds `prompt.md` or `case.json`. Nothing under a case is searched, and a directory whose name starts with
 * `_` is skipped with all it holds.
 * @param dir - The directory to search.
 * @param prefix - The names that every id starts with: those of the directories above `dir`, or the skill's name.
 * @param options - Discovery limits and error handling.
 * @param options.onError - Collecting mode: hears of each fault with the case's id, or the directory when it has none, and
 *   discovery goes on without that directory. Absent: the first fault throws.
 * @returns The cases, unsorted.
 * @throws {UsageError} When a directory cannot be read, or the name of a case's directory holds `@`, `,` or a control character, or is over 255 bytes, or
 *   `entriesOf` finds a fault, and `onError` is absent.
 */
export function discover(
  dir: string,
  prefix: string[] = [],
  options: {
    onError?: ((caseId: string, message: string) => void) | undefined;
  } = {},
): Found[] {
  return [
    ...search(dir, { names: prefix, top: true }, options.onError),
    ...entriesOf(dir, options.onError).map((entry) => ({
      id: [...prefix, entry.id].join("/"),
      entry,
    })),
  ];
}

/**
 * Words the problem of an evals folder that cannot be read, such as one that does not exist yet.
 * @param dir - The evals folder.
 * @param code - The error code, such as `ENOENT`.
 * @returns The message, with how to create a case in it.
 */
export const unreadableEvals = (dir: string, code: string): string =>
  `cannot read the evals folder ${dir} (${code}); create a case in it with skill-evals init <skill>/<case>`;

/**
 * Searches one directory of the tree that `discover` walks.
 * @param dir - The directory.
 * @param where - The names above it, and whether it is the root, whose message says to pass `--cases`.
 * @param where.names - The names of the id so far.
 * @param where.top - True for the directory that `discover` was given.
 * @param onError - As for `discover`.
 * @returns The cases below it.
 * @throws {UsageError} As for `discover`.
 */
function search(
  dir: string,
  where: { names: string[]; top: boolean },
  onError?: (caseId: string, message: string) => void,
): FoundDir[] {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    const message = where.top
      ? unreadableEvals(dir, String(code))
      : `cannot read ${dir} (${String(code)})`;
    if (!onError) throw new UsageError(message);
    onError(dir, message);
    return [];
  }
  return entries.flatMap((entry) => {
    if (!entry.isDirectory() || isSkippedName(entry.name)) return [];
    const here = path.join(dir, entry.name);
    const names = [...where.names, entry.name];
    if (!isCaseDir(here)) return search(here, { names, top: false }, onError);
    const id = names.join("/");
    const [problem] = names.flatMap((name) => nameProblem(name) ?? []);
    if (problem !== undefined) {
      const safe = clean(id) === id ? id : clean(JSON.stringify(id));
      const message = `case ${safe}: ${problem}`;
      if (!onError) throw new UsageError(message);
      onError(safe, message);
      return [];
    }
    return [{ id, dir: here }];
  });
}

/**
 * Tells whether a case's file declares variants, without reading the case in full.
 * @param found - The case.
 * @returns True when `case.json` has a `variants` key. An entry of `evals.json`, or a file that is missing, declares none. A file that cannot be read or parsed counts as true, so that
 *   loading the case reports the fault and no variant is dropped without a word.
 */
export function declaresVariants(found: Found): boolean {
  if (found.entry) return false;
  try {
    const parsed: unknown = JSON.parse(
      fs.readFileSync(path.join(found.dir, "case.json"), "utf8"),
    );
    return (
      typeof parsed === "object" && parsed !== null && "variants" in parsed
    );
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ENOENT";
  }
}
