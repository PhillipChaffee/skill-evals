import fs from "node:fs";
import path from "node:path";
import { byCodeUnit } from "./code-unit-order.js";
import { closest } from "./closest.js";
import { hasSkillFile, skillsIn } from "./subject/subject-skills.js";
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
    if (path.basename(dir) !== "evals" || !hasSkillFile(path.dirname(dir))) {
      throw new UsageError(
        `${from}: ${dir} is not a skill's evals folder; name the evals/ folder beside a skill's SKILL.md, such as skills/greet/evals`,
      );
    }
  }
  return dirs;
}

const NEVER_SEARCHED = new Set([".git", "node_modules"]);

/**
 * Finds the places a skill can live. The search follows no link, skips `.git`, `node_modules` and folders it cannot
 * read, and enters no skill and no folder that holds `.git`, such as a nested checkout.
 * @param root - The project folder.
 * @returns The project folder, then every folder named `skills` below it, in path order.
 */
export function searchSkillsFolders(root: string): string[] {
  const found = [root];
  const walk = (folder: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(folder, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((x, y) => byCodeUnit(x.name, y.name))) {
      if (!entry.isDirectory() || NEVER_SEARCHED.has(entry.name)) continue;
      const child = path.join(folder, entry.name);
      if (hasSkillFile(child) || fs.existsSync(path.join(child, ".git")))
        continue;
      if (entry.name === "skills") found.push(child);
      walk(child);
    }
  };
  walk(root);
  return found;
}

const evalsOf = (skill: string): string => path.join(skill, "evals");

const holdsCases = (skill: string): boolean =>
  fs.lstatSync(evalsOf(skill), { throwIfNoEntry: false })?.isDirectory() ===
  true;

/**
 * Finds the skills of the working tree.
 * @param root - The project root, which is itself a skill when it holds a SKILL.md.
 * @returns Each skill's name and folder: the root first, then the skills of every skills folder, in path order.
 */
const workingSkills = (root: string): [name: string, dir: string][] => [
  ...(hasSkillFile(root)
    ? [[path.basename(root), root] as [string, string]]
    : []),
  ...searchSkillsFolders(root).flatMap((folder) => skillsIn(folder)),
];

/**
 * Locates the cases of the working tree once for all versions under test.
 * @param root - The project root.
 * @returns The evals folder of every skill that has one, in the order of `workingSkills`.
 */
export const discoverCases = (root: string): string[] =>
  workingSkills(root)
    .map(([, skill]) => skill)
    .filter(holdsCases)
    .map(evalsOf);

/**
 * Names the skills with cases, whose folders each subject also loads.
 * @param cases - The skills' evals folders.
 * @returns The real path of each skill, once each, in the order of the cases.
 */
export function caseSkillDirs(cases: readonly string[]): string[] {
  const skills = cases.flatMap((dir) => {
    try {
      return [fs.realpathSync.native(path.dirname(dir))];
    } catch {
      return [];
    }
  });
  return [...new Set(skills)];
}

/**
 * Picks the skills an init ID can name.
 * @param project - The project root.
 * @param options - The resolved case locations.
 * @returns Each skill's name and evals folder: every skill of the search, or the skill of each given folder.
 * @throws {UsageError} When the list of case directories was given and is empty.
 */
function initSkills(project: string, options: CaseLocations): Place[] {
  if (options.casesFrom === "search") {
    return workingSkills(project).map(([name, skill]) => ({
      name,
      dir: evalsOf(skill),
    }));
  }
  if (options.cases.length === 0) {
    throw new UsageError("init cannot use an empty list of case directories");
  }
  return options.cases.map((dir) => ({ name: skillOf(dir), dir }));
}

const firstFolder = (id: string): string => id.slice(0, id.indexOf("/"));

/**
 * Words an init ID that starts with no skill of the project.
 * @param id - What the user typed.
 * @param skills - The skills it could have named: at least one.
 * @returns What is wrong, the ID that was most likely meant, and the names there are.
 */
function noSkill(id: string, skills: Place[]): UsageError {
  const names = [...new Set(skills.map(({ name }) => name))];
  const found = `found ${names.join(", ")}`;
  if (!id.includes("/")) {
    return new UsageError(
      `init needs a skill name before ${JSON.stringify(id)}, such as ${names[0] ?? ""}/${id}; ${found}`,
    );
  }
  const first = firstFolder(id);
  const meant = closest(first, names);
  return new UsageError(
    `no skill is named "${first}"; ${meant === undefined ? found : `did you mean ${meant}${id.slice(first.length)}?`}`,
  );
}

/**
 * Resolves an init target before its evals directory needs to exist.
 * @param project - The project root.
 * @param options - The resolved case locations.
 * @param id - The validated ID, including the skill name when supplied.
 * @returns The skill, its case root and the ID below it.
 * @throws {UsageError} When no skill is available, the ID names none of them or is ambiguous, or the evals path is a
 *   link.
 */
export function initTarget(
  project: string,
  options: CaseLocations,
  id: string,
): { skill: string; cases: string; id: string } {
  const skills = initSkills(project, options);
  const named = skills.filter(({ name }) => id.startsWith(name + "/"));
  const chosen =
    named.length > 1
      ? named.filter(({ dir }) => holdsCases(path.dirname(dir)))
      : named;
  if (named.length > 1 && chosen.length !== 1) {
    const dirs = named.map(({ dir }) => path.dirname(dir)).join(", ");
    throw new UsageError(
      `init found more than one skill named "${named[0]?.name ?? ""}": ${dirs}; pass --cases <one of them>/evals to choose`,
    );
  }
  const skill = chosen[0] ?? (skills.length === 1 ? skills[0] : undefined);
  if (!skill) {
    if (!skills.length) {
      throw new UsageError(
        "init found no skill. Create one in a folder named skills, such as .claude/skills/greet/SKILL.md or skills/greet/SKILL.md, then run skill-evals init greet/morning --kind outcome",
      );
    }
    throw noSkill(id, skills);
  }
  // One skill needs no name in the ID, but a first folder that is nearly its name is a typo and no folder of cases.
  if (!chosen[0] && closest(firstFolder(id), [skill.name]) !== undefined) {
    throw noSkill(id, skills);
  }
  const { dir, name } = skill;
  if (fs.lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new UsageError(`init cannot write through the symbolic link ${dir}`);
  }
  return {
    skill: name,
    cases: dir,
    id: chosen[0] ? id.slice(name.length + 1) : id,
  };
}
