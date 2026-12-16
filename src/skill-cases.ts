import fs from "node:fs";
import path from "node:path";
import { skillFolders } from "./subject-skills.js";
import { UsageError } from "./scope.js";

/** A skill with a directory in which it can keep its cases. */
interface Place {
  name: string;
  dir: string;
}

/** Where the case directories came from: `--cases`, the config file, or the search for skills. */
type CasesFrom = "flag" | "config" | "search";

/** The skills' evals folders of a command, and where they came from. */
export interface CaseLocations {
  cases: string[];
  casesFrom: CasesFrom;
}

/**
 * Names the skill whose evals folder holds cases.
 * @param casesDir - A skill's evals folder.
 * @returns The skill folder's name, which starts every case ID below it.
 */
export const skillOf = (casesDir: string): string =>
  path.basename(path.dirname(casesDir));

/**
 * Checks that each folder given for cases is a skill's evals folder.
 * @param dirs - Absolute paths.
 * @param from - Where they were given, which starts the message.
 * @returns The folders, unchanged.
 * @throws {UsageError} When a folder is not named evals or its parent holds no SKILL.md.
 */
export function skillCases(dirs: string[], from: string): string[] {
  for (const dir of dirs) {
    if (
      path.basename(dir) !== "evals" ||
      !fs.existsSync(path.join(path.dirname(dir), "SKILL.md"))
    ) {
      throw new UsageError(
        `${from}: ${dir} is not a skill's evals folder; name the evals/ folder beside a skill's SKILL.md, such as skills/greet/evals`,
      );
    }
  }
  return dirs;
}

const directory = (dir: string): boolean =>
  fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() === true;

const places = (project: string): Place[] =>
  skillFolders(project, path.basename(project)).map(([name, skill]) => ({
    name,
    dir: path.join(skill, "evals"),
  }));

/**
 * Locates the cases of the working tree once for all versions under test.
 * @param root - The project root.
 * @returns The evals folders that exist.
 */
export function discoverCases(root: string): string[] {
  return places(root)
    .map(({ dir }) => dir)
    .filter(directory);
}

/**
 * Resolves an init target before its evals directory needs to exist.
 * @param project - The project root.
 * @param options - The resolved case locations.
 * @param id - The validated ID, including the skill name when supplied.
 * @returns A case root and the ID below it.
 * @throws {UsageError} When no skill is available, the skill is ambiguous, or its evals path is a link.
 */
export function initTarget(
  project: string,
  options: CaseLocations,
  id: string,
): { cases: string; id: string } {
  const skills =
    options.casesFrom === "search"
      ? places(project)
      : options.cases.map((dir) => ({ name: skillOf(dir), dir }));
  const named = skills.find(({ name }) => id.startsWith(name + "/"));
  const skill = named ?? (skills.length === 1 ? skills[0] : undefined);
  if (!skill) {
    if (!skills.length) {
      throw new UsageError(
        "init needs a skill. Create skills/greet/SKILL.md, then run skill-evals init greet/morning --kind outcome",
      );
    }
    throw new UsageError(
      "init needs a skill name in the case id, such as greet/morning",
    );
  }
  const { dir, name } = skill;
  if (fs.lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new UsageError(`init cannot write through the symbolic link ${dir}`);
  }
  return { cases: dir, id: named ? id.slice(name.length + 1) : id };
}
