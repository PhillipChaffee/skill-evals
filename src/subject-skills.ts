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
 * Orders texts by UTF-16 code unit, which gives the same order on every machine, unlike `localeCompare`.
 * @param x - A text.
 * @param y - Another text.
 * @returns A negative number, zero or a positive number, as `sort` takes.
 */
export const byCodeUnit = (x: string, y: string): number =>
  x < y ? -1 : x > y ? 1 : 0;

/**
 * Tells whether a link leads to a directory inside another directory.
 * @param link - A symbolic link.
 * @param root - The directory it must stay in.
 * @returns True when the link's real path is a directory inside `root`.
 */
function leadsInside(link: string, root: string): boolean {
  try {
    const down = path.relative(fs.realpathSync(root), fs.realpathSync(link));
    return (
      !(down.startsWith("..") || path.isAbsolute(down)) &&
      fs.statSync(link).isDirectory()
    );
  } catch {
    return false;
  }
}

/**
 * Lists the skills directly in one folder.
 * @param folder - A folder that may hold skills; a missing folder holds none.
 * @param inside - Only for a subject's skills: a folder that is a link is read when it leads inside this directory.
 *   Without it, a link holds no skills, so the search for cases follows no link.
 * @returns Each skill's name and directory, in code unit order of the names.
 */
export function skillsIn(
  folder: string,
  inside?: string,
): [name: string, dir: string][] {
  const stat = fs.lstatSync(folder, { throwIfNoEntry: false });
  const readable =
    stat?.isDirectory() === true ||
    (stat?.isSymbolicLink() === true &&
      inside !== undefined &&
      leadsInside(folder, inside));
  if (!readable) return [];
  return fs
    .readdirSync(folder, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() && hasSkillFile(path.join(folder, entry.name)),
    )
    .sort((x, y) => byCodeUnit(x.name, y.name))
    .map((entry) => [entry.name, path.join(folder, entry.name)]);
}

/** Where a subject's skills are, besides its own top folder and its `skills/` folder. */
export interface SkillsLookup {
  /** The skill name of the subject's own SKILL.md. */
  ownName: string;
  /** What an error message calls the subject's directory. */
  shown: string;
  /** The skills with cases this command uses, relative to the subject. The subject loads every skill beside them. */
  caseSkills: readonly string[];
}

/**
 * Finds the skills of a subject: its own SKILL.md, then every skill in its top folder, in `skills/` and in each folder
 * that holds a skill with cases. A folder listed twice is read once. A folder that is a link is read when it leads
 * inside the subject, and a skill reached twice through links is found once.
 * @param dir - The subject or its export.
 * @param lookup - The own name, the shown name and the skills with cases.
 * @returns Skill name to its directory, in code unit order of the names.
 * @throws {UsageError} When two skills share a name. When both have cases, the message gives the same advice as the
 *   clash of their case IDs.
 */
export function findSkills(
  dir: string,
  lookup: SkillsLookup,
): Record<string, string> {
  const withCases = new Set(
    lookup.caseSkills.map((one) => path.normalize(one)),
  );
  const folders = new Set(
    [".", "skills", ...[...withCases].map((one) => path.dirname(one))].map(
      (folder) => path.normalize(folder),
    ),
  );
  const reached = new Set<string>();
  // A skills folder that links to another one shows its skills twice; each is one skill.
  const found: [string, string][] = [
    ...(hasSkillFile(dir) ? [[lookup.ownName, dir] as [string, string]] : []),
    ...[...folders].flatMap((folder) => skillsIn(path.join(dir, folder), dir)),
  ].filter(([, skill]) => {
    const real = fs.realpathSync(skill);
    if (reached.has(real)) return false;
    reached.add(real);
    return true;
  });
  const seen = new Map<string, string>();
  for (const [name, skill] of found) {
    const first = seen.get(name);
    if (first !== undefined) {
      const relA = path.relative(dir, first) || ".";
      const relB = path.relative(dir, skill);
      throw new UsageError(
        withCases.has(relA) && withCases.has(relB)
          ? `${lookup.shown} holds two skills named "${name}" that have cases, ${relA} and ${relB}, so their case ids would clash; rename one skill folder, or choose one with --cases <skill>/evals or the config key cases`
          : `${lookup.shown} holds two skills named "${name}": ${relA} and ${relB}; rename one, or leave one out with the config key subjectExclude`,
      );
    }
    seen.set(name, skill);
  }
  return Object.fromEntries(found.sort(([x], [y]) => byCodeUnit(x, y)));
}
