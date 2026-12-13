import fs from "node:fs";
import path from "node:path";
import { skillFolders } from "./subject-skills.js";
import { UsageError } from "./scope.js";

/** A skill with a directory in which it can keep its cases. */
interface Place {
  name: string;
  dir: string;
}

/** The case directories and the skill names that supply their case IDs. */
export interface CaseLocations {
  cases: string[];
  /** Present only when neither the caller nor the project specified case directories. */
  skillNames?: ReadonlyMap<string, string>;
}

const directory = (dir: string): boolean =>
  fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() === true;

const places = (project: string): Place[] =>
  skillFolders(project, path.basename(project)).map(([name, skill]) => ({
    name,
    dir: path.join(skill, "evals"),
  }));

const projectCases = (root: string): string =>
  path.join(root, "evals", "cases");

/**
 * Locates the cases of the working tree once for all versions under test.
 * @param root - The project root.
 * @returns Existing roots, with a stable skill prefix even for a single skill.
 */
export function discoverCases(root: string): CaseLocations {
  const legacy = projectCases(root);
  const cases = fs.existsSync(legacy) ? [legacy] : [];
  const skillNames = new Map<string, string>();
  for (const { name, dir } of places(root)) {
    if (!directory(dir)) continue;
    cases.push(dir);
    skillNames.set(dir, name);
  }
  return { cases, skillNames };
}

/**
 * Resolves an init target before its evals directory needs to exist.
 * @param project - The project root.
 * @param options - The resolved case locations.
 * @param id - The validated ID, including the skill name when supplied.
 * @returns A case root and the ID below it.
 * @throws {UsageError} When no target is available, the skill is ambiguous, or its evals path is a link.
 */
export function initTarget(
  project: string,
  options: CaseLocations,
  id: string,
): { cases: string; id: string } {
  const [first] = options.cases;
  if (!options.skillNames) {
    if (!first)
      throw new UsageError("init cannot use an empty list of case directories");
    return { cases: first, id };
  }
  const skills = places(project);
  const named = skills.find(({ name }) => id.startsWith(name + "/"));
  if (!named && first && !options.skillNames.has(first))
    return { cases: first, id };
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
