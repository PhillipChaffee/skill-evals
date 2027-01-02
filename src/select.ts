import type { Case, LoadOptions } from "./cases/cases.js";
import { loadWhere } from "./cases/cases.js";
import type { CaseRoot } from "./cases/case-roots.js";
import { dirsOf, repeatedIds } from "./cases/case-roots.js";
import { baseGlobOf, globToRegExp, mayReachVariantOf } from "./glob.js";
import type { Found } from "./discover.js";
import { declaresVariants } from "./discover.js";
import { UsageError } from "./scope.js";

/** How to add a first case when the CLI finds no case directories. */
export const NO_CASES =
  "No cases found. A case is a folder in the evals/ folder beside a skill's SKILL.md, such as .claude/skills/greet/evals/morning/ or skills/greet/evals/morning/, or an entry of an evals.json in that folder. skill-evals searches the whole project for folders named skills, and for skill folders at its top. Create a case with: skill-evals init greet/morning --kind outcome";

/** Which cases a command works on. Every part that is set must hold; a part that is absent holds for every case. */
export interface Selection {
  /** Globs over case ids: a case is chosen when any of them matches its id. */
  ids?: string[];
  /** Globs over case ids: a case is dropped when any of them matches its id. */
  notIds?: string[];
  /** A case is chosen when it has any of these tags. */
  tagsAny?: string[];
  /** A case is chosen when it has every one of these tags. */
  tagsAll?: string[];
  /** A case is dropped when it has any of these tags. */
  notTags?: string[];
}

/** The options that make a `Selection`, under the names the code uses for the flags. */
export interface SelectionOptions {
  /** Globs over case ids to run; one glob, or a list of them. Default: every case. */
  caseGlob?: string | string[] | undefined;
  /** Globs over case ids to leave out. */
  notCase?: string[] | undefined;
  /** Run a case that has any of these tags. */
  tag?: string[] | undefined;
  /** Run a case that has all of these tags. */
  tagAll?: string[] | undefined;
  /** Leave out a case that has any of these tags. */
  notTag?: string[] | undefined;
}

/**
 * Splits the values of a repeatable flag into items.
 * @param values - Each time the flag was given, its text.
 * @returns The items: a comma separates them, except inside braces, where a comma belongs to the glob. Spaces around
 *   an item and empty items are dropped.
 */
export function splitList(values: string[]): string[] {
  return values.flatMap((text) => {
    const items: string[] = [];
    let depth = 0;
    let item = "";
    for (const char of text) {
      if (char === "{") depth++;
      else if (char === "}" && depth > 0) depth--;
      if (char === "," && depth === 0) {
        items.push(item);
        item = "";
      } else {
        item += char;
      }
    }
    return [...items, item].map((each) => each.trim()).filter(Boolean);
  });
}

/**
 * Makes the selection that the options of a command ask for.
 * @param options - The `--case`, `--not-case`, `--tag`, `--tag-all` and `--not-tag` options.
 * @returns The same request as a selection.
 */
export function selectionOf(options: SelectionOptions): Selection {
  const { caseGlob, notCase, tag, tagAll, notTag } = options;
  return {
    ...(caseGlob !== undefined && { ids: [caseGlob].flat() }),
    ...(notCase && { notIds: notCase }),
    ...(tag && { tagsAny: tag }),
    ...(tagAll && { tagsAll: tagAll }),
    ...(notTag && { notTags: notTag }),
  };
}

/** What the id parts of a selection say, as two tests. */
interface IdTests {
  /** Decides, before a case is read, whether it may be chosen. */
  mayLoad: (found: Found) => boolean;
  /** Decides whether a loaded case or variant is chosen: a glob matches its full id or its case's path. */
  chooses: (one: Pick<Case, "id" | "base">) => boolean;
}

/**
 * Tells which ids a selection lets through.
 * @param by - The selection; its tag parts are not looked at.
 * @returns The two tests. A glob that names a variant is tried on the case's path by its part before the `@`, so a
 *   case that part does not reach is never read, unless a wildcard glob could match one of its variants' ids and
 *   its case file declares variants.
 * @throws {UsageError} When a glob has a `{` that is never closed.
 */
function idTests(by: Selection): IdTests {
  const wantedText = by.ids ?? ["**"];
  const wanted = wantedText.map(globToRegExp);
  const unwanted = (by.notIds ?? []).map(globToRegExp);
  const anyOf = (globs: RegExp[], ...ids: string[]) =>
    globs.some((glob) => ids.some((id) => glob.test(id)));
  const wantedBases = wantedText.map((glob) => globToRegExp(baseGlobOf(glob)));
  return {
    mayLoad: (found) =>
      !anyOf(unwanted, found.id) &&
      (anyOf(wantedBases, found.id) ||
        (wantedText.some((glob) => mayReachVariantOf(glob, found.id)) &&
          declaresVariants(found))),
    chooses: ({ id, base }) =>
      anyOf(wanted, id, base) && !anyOf(unwanted, id, base),
  };
}

/**
 * Chooses cases.
 * @param cases - The loaded cases.
 * @param by - The selection.
 * @returns The cases that match every part of the selection, in their order. A tag filter looks at the tags of the
 *   variant, which include its case's.
 */
export function selectCases(cases: Case[], by: Selection): Case[] {
  const { chooses } = idTests(by);
  const { tagsAny = [], tagsAll = [], notTags = [] } = by;
  return cases.filter(
    (one) =>
      chooses(one) &&
      (tagsAny.length === 0 || tagsAny.some((tag) => one.tags.includes(tag))) &&
      tagsAll.every((tag) => one.tags.includes(tag)) &&
      !notTags.some((tag) => one.tags.includes(tag)),
  );
}

/**
 * Says what a selection asks for, for an error message.
 * @param by - The selection.
 * @returns A single glob in quotes when that is all it holds, else the flags that make it; an empty text for a
 *   selection that asks for nothing.
 */
function describe(by: Selection): string {
  const { ids = [], notIds = [], tagsAny = [], tagsAll = [] } = by;
  if (
    ids.length === 1 &&
    notIds.length +
      tagsAny.length +
      tagsAll.length +
      (by.notTags ?? []).length ===
      0
  ) {
    return `"${String(ids[0])}"`;
  }
  const parts: [string, string[]][] = [
    ["--case", ids],
    ["--not-case", notIds],
    ["--tag", tagsAny],
    ["--tag-all", tagsAll],
    ["--not-tag", by.notTags ?? []],
  ];
  const given = parts.filter(([, items]) => items.length > 0);
  if (given.length === 0) return "";
  return `the selection (${given.map(([flag, items]) => `${flag} ${items.join(",")}`).join(" ")})`;
}

/**
 * Loads the cases of a suite and chooses among them. A case whose id the selection rules out is never read.
 * @param roots - The directories to search. Discovered cases use their skill name as a prefix.
 * @param by - Which cases to choose.
 * @param options - How to treat unknown keys, and whether to collect load errors. When `onError` is set, an empty
 *   choice is not an error if some case failed to load, because the case asked for may be one of them.
 * @returns The chosen cases, sorted by id.
 * @throws {UsageError} When a directory cannot be read, a case is invalid, two cases have one id, or no case is
 *   chosen; with `onError`, only when no case is chosen and none failed.
 */
export function loadSelection(
  roots: CaseRoot[],
  by: Selection,
  options: LoadOptions,
): Case[] {
  if (roots.length === 0) {
    throw new UsageError(NO_CASES);
  }
  const failures: string[] = [];
  const { onError } = options;
  const collecting = onError && {
    onError: (caseId: string, message: string) => {
      failures.push(caseId);
      onError(caseId, message);
    },
  };
  const loaded = roots
    .flatMap((root) =>
      loadWhere(root.dir, idTests(by).mayLoad, {
        ...options,
        ...collecting,
        prefix: root.prefix,
      }),
    )
    .sort((x, y) => x.id.localeCompare(y.id));
  const twice = repeatedIds(loaded.map(({ id }) => id));
  if (twice.length > 0) {
    throw new UsageError(
      `more than one case has the id ${twice.join(", ")} in ${dirsOf(roots).join(", ")}`,
    );
  }
  const chosen = selectCases(loaded, by);
  if (chosen.length === 0 && failures.length === 0) {
    const asked = describe(by);
    throw new UsageError(
      `no case in ${dirsOf(roots).join(", ")}${asked && ` matches ${asked}`}`,
    );
  }
  return chosen;
}

/** How many of the cases name one skill as a target. */
export interface Coverage {
  skill: string;
  /** Every case that names it. */
  cases: number;
  /** The guard cases. */
  guards: number;
}

/**
 * Counts the cases of each target skill.
 * @param cases - The chosen cases.
 * @returns One row for each name in the `targets` of any case, sorted by name.
 */
export function coverageOf(cases: Case[]): Coverage[] {
  const skills = [...new Set(cases.flatMap(({ targets }) => targets))].sort();
  return skills.map((skill) => {
    const named = cases.filter(({ targets }) => targets.includes(skill));
    return {
      skill,
      cases: named.length,
      guards: named.filter(({ guard }) => guard).length,
    };
  });
}
