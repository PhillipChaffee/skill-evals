import { readNeeds } from "../capabilities.js";
import { caseEnvProblem } from "../env.js";
import { parseBy, parseVias } from "./call-fields.js";
import { JUDGE_PARSERS } from "./judge-fields.js";
import { pathProblem } from "./path-problem.js";
import { regex } from "./rules.js";
import { readSteps } from "../setup-steps.js";
import { TOOL_KINDS } from "../harnesses/shared.js";
import { isObject, messageOf } from "../scope.js";
import {
  failure,
  nonEmptyObjects,
  objects,
  ranged,
  text,
  whole,
} from "./field-read.js";
import type { FieldAt, FieldDef, FieldParser, FieldType } from "./fields.js";
import { SLUG_PATTERN } from "./fields.js";

const TAG = new RegExp(SLUG_PATTERN);
const SLUG_RULE =
  "lowercase letters, digits and hyphens, starting with a letter or digit";

// The parser of each field type. A type whose real parser lives in another module starts with a plain one, and that
// module replaces it with registerParser. This module imports no module that uses it, so no cycle can form.
const PARSERS: Record<FieldType, FieldParser> = {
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
    const kind = text(value, at);
    if (!(TOOL_KINDS as readonly string[]).includes(kind)) {
      throw failure(
        at,
        `unknown tool kind "${kind}"; known: ${TOOL_KINDS.join(", ")}`,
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
    return value;
  },
  needs: (value, at) => readNeeds(value, at.where),
  steps: (value, at) => readSteps(value, at.where),
  vias: parseVias,
  by: (value, at) => parseBy(value, at.where),
  scope: (value, at) => PARSERS.object(value, at),
  matcher: (value, at) => PARSERS.object(value, at),
  matchers: (value, at) => objects(value, at),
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
 * Replaces the parser of a field type. The module that owns the real parser of a type calls this when it loads, so
 * `field-parsers.ts` never imports it.
 * @param type - The field type.
 * @param parser - What reads a value of the type; it throws a `UsageError` for a value it rejects.
 * @returns The parser it replaced, so that a test can put it back.
 */
export function registerParser(
  type: FieldType,
  parser: FieldParser,
): FieldParser {
  const previous = PARSERS[type];
  PARSERS[type] = parser;
  return previous;
}

/**
 * Reads the value of one field with the parser of its type.
 * @param defs - The table that defines the field.
 * @param name - The key.
 * @param at - Where the key is; its `siblings` hold the value.
 * @returns The value, as its type's parser reads it.
 * @throws {UsageError} When the key is not in the table, or the parser rejects the value.
 */
export function readField(
  defs: Record<string, FieldDef>,
  name: string,
  at: FieldAt,
): unknown {
  const def = Object.hasOwn(defs, name) ? defs[name] : undefined;
  if (!def) throw failure(at, `unknown key "${name}"`);
  return PARSERS[def.type](at.siblings[name], { ...at, name, def });
}
