import { readNeeds } from "../capabilities.js";
import { checkLineBounds } from "./bounds.js";
import { caseEnvProblem } from "../env.js";
import { parseBy, parseVias } from "./call-fields.js";
import { JUDGE_PARSERS } from "./judge-fields.js";
import { pathProblem } from "./path-problem.js";
import { regex } from "./pattern.js";
import { readSteps } from "../setup-steps.js";
import { TOOL_KINDS } from "../harnesses/shared.js";
import { isObject, messageOf, UsageError } from "../scope.js";
import type { ToolMatcher } from "../matchers.js";
import { MATCHER_KEYS } from "../matchers.js";
import { failure, nonEmptyObjects, ranged, text, whole } from "./field-read.js";
import type {
  FieldAt,
  FieldDef,
  FieldParser,
  FieldValues,
  Reader,
  ValueOf,
} from "./fields.js";
import { SLUG_PATTERN } from "./fields.js";
import type { Scope } from "./transcript-slice.js";

const TAG = new RegExp(SLUG_PATTERN);
const SLUG_RULE =
  "lowercase letters, digits and hyphens, starting with a letter or digit";

const SUBJECT_KEYS = ["kind", "name", "inputMatches", "by", "dispatches"];

/**
 * Reads one matcher.
 * @param raw - The parsed value.
 * @param where - Names the file, the check and the key in an error message.
 * @param extras - Keys the matcher takes besides its own, such as `which`, with their definitions. They come back
 *   in the result, read with their types.
 * @returns The matcher, and the extras that were set.
 * @throws {UsageError} For a value that is not an object, a key that is unknown, a value of the wrong type, or a
 *   matcher that names none of `kind`, `name`, `inputMatches` and `by`.
 */
export function parseMatcher(
  raw: unknown,
  where: string,
  extras: Record<string, FieldDef> = {},
): ToolMatcher {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new UsageError(`${where}: a matcher must be an object`);
  }
  const given = raw as Record<string, unknown>;
  const defs = { ...MATCHER_KEYS, ...extras };
  const at = { where, owner: "a matcher", siblings: given };
  const unknown = Object.keys(given).find((key) => !Object.hasOwn(defs, key));
  if (unknown !== undefined) {
    throw new UsageError(
      `${where}: unknown key "${unknown}" for a matcher; allowed: ${Object.keys(defs).join(", ")}`,
    );
  }
  const read = Object.fromEntries(
    Object.keys(given).map((key) => [key, readField(defs, key, at)]),
  );
  checkLineBounds(read, where);
  if (!SUBJECT_KEYS.some((key) => key in read)) {
    throw new UsageError(
      `${where}: a matcher needs at least one of ${SUBJECT_KEYS.map((key) => `"${key}"`).join(", ")}`,
    );
  }
  return read;
}

// Reads a list of matchers, each with the extras of the field.
const parseMatchers: FieldParser<ToolMatcher[]> = (value, at) => {
  const where = `${at.where}.${at.name}`;
  if (!Array.isArray(value) || value.length === 0) {
    throw new UsageError(`${where}: must be a non-empty list of matchers`);
  }
  return value.map((item, position) =>
    parseMatcher(item, `${where}[${String(position)}]`, at.def.extras),
  );
};

const SCOPE_WORDS = ["first_message", "final_message", "any"];
const SCOPE_FORMS =
  'one of "first_message", "final_message", "any", an object with exactly one of "before" and "after", or "first_message": true with "before"';

// Reads a `scope`: a word, or an object of one of the three forms with exactly these keys.
const parseScope: FieldParser<Scope> = (value, at) => {
  const where = `${at.where}.${at.name}`;
  const wrong = new UsageError(`${where}: the scope must be ${SCOPE_FORMS}`);
  if (typeof value === "string") {
    if (!SCOPE_WORDS.includes(value)) throw wrong;
    return value as Scope;
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw wrong;
  }
  const given = value as Record<string, unknown>;
  const keys = Object.keys(given).sort().join();
  const matcher = (key: string) => parseMatcher(given[key], `${where}.${key}`);
  if (keys === "before" || keys === "after") {
    return keys === "before"
      ? { before: matcher("before") }
      : { after: matcher("after") };
  }
  if (keys === "before,first_message" && given["first_message"] === true) {
    return { first_message: true, before: matcher("before") };
  }
  throw wrong;
};

// The parser of each field type.
const PARSERS: {
  [Type in keyof FieldValues]: FieldParser<FieldValues[Type]>;
} = {
  text: (value, at) => text(value, at),
  regex: (value, at) => {
    const pattern = text(value, at);
    const { flags } = at.siblings;
    try {
      regex(pattern, typeof flags === "string" ? flags : "");
    } catch (error) {
      throw failure(at, messageOf(error));
    }
    return pattern;
  },
  flags: (value, at) => {
    const flags = text(value, at);
    try {
      regex("", flags);
    } catch (error) {
      throw failure(at, messageOf(error));
    }
    return flags;
  },
  path: (value, at) => {
    const file = text(value, at);
    const problem = pathProblem(file);
    if (problem) throw failure(at, problem);
    return file;
  },
  glob: (value, at) => text(value, at),
  kind: (value, at) => {
    const word = text(value, at);
    const kind = TOOL_KINDS.find((each) => each === word);
    if (kind === undefined) {
      throw failure(
        at,
        `unknown tool kind "${word}"; known: ${TOOL_KINDS.join(", ")}`,
      );
    }
    return kind;
  },
  int: whole(1, "a positive integer"),
  count: whole(0, "a whole number, 0 or more"),
  unit: ranged(0),
  signed: ranged(-1),
  number: (value, at) => {
    if (!(typeof value === "number" && Number.isFinite(value) && value > 0)) {
      throw failure(at, `${at.name} must be a positive number`);
    }
    return value;
  },
  bool: (value, at) => {
    if (typeof value !== "boolean") {
      throw failure(at, `${at.name} must be true or false`);
    }
    return value;
  },
  enum: (value, at) => {
    const word = text(value, at);
    const values = at.def.values ?? [];
    if (!values.includes(word)) {
      throw failure(
        at,
        `"${at.name}" must be ${values.map((each) => `"${each}"`).join(" or ")}`,
      );
    }
    return word;
  },
  texts: (value, at) => {
    if (
      !Array.isArray(value) ||
      value.length === 0 ||
      !value.every((item) => typeof item === "string" && item !== "")
    ) {
      throw failure(
        at,
        `"${at.name}" must be a non-empty list of non-empty strings`,
      );
    }
    return value as string[];
  },
  tags: (value, at) => {
    if (
      !Array.isArray(value) ||
      !value.every((tag) => typeof tag === "string" && TAG.test(tag))
    ) {
      throw failure(at, `"${at.name}" must be a list of tags: ${SLUG_RULE}`);
    }
    return value as string[];
  },
  slug: (value, at) => {
    if (typeof value !== "string" || !TAG.test(value)) {
      throw failure(at, `"${at.name}" must be a slug: ${SLUG_RULE}`);
    }
    return value;
  },
  ...JUDGE_PARSERS,
  answers: (value, at) => PARSERS.object(value, at),
  harnesses: (value, at) => PARSERS.texts(value, at),
  variants: nonEmptyObjects,
  turns: nonEmptyObjects,
  envvars: (value, at) => {
    if (!isObject(value)) {
      throw failure(at, `"${at.name}" must be an object of variable values`);
    }
    const problem = Object.entries(value)
      .map(([name, setting]) => caseEnvProblem(name, setting))
      .find(Boolean);
    if (problem) throw failure(at, `${at.name} ${problem}`);
    return value as Record<string, string>;
  },
  needs: (value, at) => readNeeds(value, at.where),
  steps: (value, at) => readSteps(value, at.where),
  vias: parseVias,
  by: (value, at) => parseBy(value, at.where),
  scope: parseScope,
  matcher: (value, at) =>
    parseMatcher(value, `${at.where}.${at.name}`, at.def.extras),
  matchers: parseMatchers,
  object: (value, at) => {
    if (!isObject(value)) {
      throw failure(
        at,
        `"${at.name}" must be ${at.def.expected ?? "an object"}`,
      );
    }
    return value;
  },
};

/**
 * Reads the value of one field with the parser of its type.
 * @param defs - The table that defines the field.
 * @param name - The key.
 * @param at - Where the key is; its `siblings` hold the value.
 * @returns The value, as its type's parser reads it.
 * @throws {UsageError} When the key is not in the table, or the parser rejects the value.
 */
export function readField<
  Defs extends Record<string, FieldDef>,
  Key extends keyof Defs & string,
>(defs: Defs, name: Key, at: FieldAt): ValueOf<Defs[Key]> {
  const def = Object.hasOwn(defs, name) ? defs[name] : undefined;
  if (!def) throw failure(at, `unknown key "${name}"`);
  // The one cast between the tables and their types: `PARSERS` has a parser of the right type for each field type.
  return PARSERS[def.type](at.siblings[name], {
    ...at,
    name,
    def,
  }) as ValueOf<Defs[Key]>;
}

/**
 * Makes the function that reads the keys of one object.
 * @param defs - The table that defines its keys.
 * @param at - Where the object is; its `siblings` are the object.
 * @returns A function that reads a key as `readField` does, and gives undefined for a key that the object leaves out.
 */
export const readerOf =
  <Defs extends Record<string, FieldDef>>(
    defs: Defs,
    at: FieldAt,
  ): Reader<Defs> =>
  (key) =>
    at.siblings[key as string] === undefined
      ? undefined
      : readField(defs, key as typeof key & string, at);
