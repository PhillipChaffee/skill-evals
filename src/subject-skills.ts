import fs from "node:fs";
import path from "node:path";
import { UsageError } from "./scope.js";

/**
 * Tells whether a directory is a skill.
 * @param dir - Any directory.
 * @returns True when it holds a `SKILL.md` file.
 */
export const hasSkillFile = (dir: string): boolean =>
  fs
    .statSync(path.join(dir, "SKILL.md"), { throwIfNoEntry: false })
    ?.isFile() === true;

/**
 * Lists the skills directly in one folder, without following links.
 * @param folder - A folder that may hold skills; a link or a missing folder holds none.
 * @returns Each skill's name and directory, in name order.
 */
export function skillsIn(folder: string): [name: string, dir: string][] {
  if (!fs.lstatSync(folder, { throwIfNoEntry: false })?.isDirectory())
    return [];
  return fs
    .readdirSync(folder, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() && hasSkillFile(path.join(folder, entry.name)),
    )
    .sort((x, y) => x.name.localeCompare(y.name))
    .map((entry) => [entry.name, path.join(folder, entry.name)]);
}

/** Where a subject's skills are, besides its own top folder and its `skills/` folder. */
export interface SkillsLookup {
  /** The skill name of the subject's own SKILL.md. */
  ownName: string;
  /** What an error message calls the subject's directory. */
  shown: string;
  /** Folders relative to the subject that hold the skills with cases. */
  folders: readonly string[];
}

/**
 * Finds the skills of a subject: its own SKILL.md, then every skill in its top folder, in `skills/` and in each folder
 * of the lookup. A folder listed twice is read once.
 * @param dir - The subject or its export.
 * @param lookup - The own name, the shown name and the folders with cases.
 * @returns Skill name to its directory, in name order.
 * @throws {UsageError} When two skills share a name.
 */
export function findSkills(
  dir: string,
  lookup: SkillsLookup,
): Record<string, string> {
  const folders = new Set(
    [".", "skills", ...lookup.folders].map((folder) => path.normalize(folder)),
  );
  const found: [string, string][] = [
    ...(hasSkillFile(dir) ? [[lookup.ownName, dir] as [string, string]] : []),
    ...[...folders].flatMap((folder) => skillsIn(path.join(dir, folder))),
  ];
  const seen = new Map<string, string>();
  for (const [name, skill] of found) {
    const first = seen.get(name);
    if (first !== undefined) {
      const relA = path.relative(dir, first) || ".";
      const relB = path.relative(dir, skill);
      throw new UsageError(
        `${lookup.shown} holds two skills named "${name}": ${relA} and ${relB}; rename one, or leave one out with the config key subjectExclude`,
      );
    }
    seen.set(name, skill);
  }
  return Object.fromEntries(found.sort(([x], [y]) => x.localeCompare(y)));
}
