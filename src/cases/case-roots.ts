import fs from "node:fs";
import path from "node:path";
import type { CaseLocations } from "../skill-cases.js";
import { skillOf } from "../skill-cases.js";
import { nameProblem } from "./case-id.js";
import { UsageError } from "../scope.js";

const ONE = 1;

/** One directory that holds cases. */
export interface CaseRoot {
  /** The absolute path. */
  dir: string;
  /** The skill's folder name, which starts the ID of each of its cases. */
  prefix: string;
}

/**
 * Turns a value that is one text or a list of texts into a list.
 * @param value - A text, a list of texts, or nothing.
 * @returns The list; empty for nothing.
 */
export const listOf = (value: string | string[] | undefined): string[] =>
  value === undefined ? [] : [value].flat();

/**
 * Resolves a directory's links, if it exists.
 * @param dir - A path that may not exist.
 * @returns Its real path, or its absolute path when it cannot be resolved.
 */
function realOf(dir: string): string {
  try {
    return fs.realpathSync(dir);
  } catch {
    return path.resolve(dir);
  }
}

/**
 * Tells whether a directory is the same as another or holds it.
 * @param outer - A real path.
 * @param inner - Another real path.
 * @returns True when `inner` is `outer` or is below it.
 */
function holds(outer: string, inner: string): boolean {
  const down = path.relative(outer, inner);
  return down === "" || !(down.startsWith("..") || path.isAbsolute(down));
}

/**
 * Names the roots of a command.
 * @param options - The skills' evals folders.
 * @returns The roots, in the order of the folders.
 * @throws {UsageError} When one evals folder is listed twice or holds another (compared by real path, links included),
 *   because a case would be found twice; when two skills have the same folder name, because their ids would clash; or
 *   when a skill's folder name could not be a part of a case id. Each message names the folders.
 */
export function rootsOf(options: Pick<CaseLocations, "cases">): CaseRoot[] {
  const roots = options.cases.map((dir) => ({ dir, prefix: skillOf(dir) }));
  const seen = new Map<string, string>();
  const resolved = roots.map((root) => ({ ...root, real: realOf(root.dir) }));
  resolved.forEach(({ dir, real }, index) => {
    for (const other of resolved.slice(index + ONE)) {
      if (!holds(real, other.real) && !holds(other.real, real)) continue;
      if (real === other.real) {
        const also = other.dir === dir ? "" : `, also as ${other.dir}`;
        throw new UsageError(
          `the evals folder ${dir} is listed twice${also}; name each skill's evals folder once`,
        );
      }
      const [outer, inner] = holds(real, other.real)
        ? [dir, other.dir]
        : [other.dir, dir];
      throw new UsageError(
        `the evals folder ${inner} is inside the evals folder ${outer}, so its cases would be found twice; move the skill ${path.dirname(inner)} out of ${outer}`,
      );
    }
  });
  for (const { dir, prefix: name } of roots) {
    const skill = path.dirname(dir);
    const first = seen.get(name);
    if (first !== undefined) {
      throw new UsageError(
        `two skills named "${name}" have cases, ${first} and ${skill}, so their case ids would clash; rename one skill folder, or choose one with --cases <skill>/evals or the config key cases`,
      );
    }
    const problem = nameProblem(name);
    if (problem !== null) {
      throw new UsageError(
        `the skill folder ${skill} starts every case id with its name, and ${problem}; rename the skill folder`,
      );
    }
    seen.set(name, skill);
  }
  return roots;
}

/**
 * Lists the directories of the roots.
 * @param roots - Case roots.
 * @returns The absolute path of each, in the order of the roots.
 */
export const dirsOf = (roots: CaseRoot[]): string[] =>
  roots.map(({ dir }) => dir);

/**
 * Checks that no id is used twice.
 * @param ids - The ids of every loaded case.
 * @returns The ids that were used twice, and no other; empty when all are different.
 */
export function repeatedIds(ids: string[]): string[] {
  const seen = new Set<string>();
  const again = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) again.add(id);
    seen.add(id);
  }
  return [...again].sort();
}
