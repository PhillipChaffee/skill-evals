import { CALL_FIELDS } from "./call-fields.js";
import { COMMAND_FIELDS } from "./command-fields.js";
import { NEED_FIELDS } from "./need-fields.js";
import { FILE_FIELDS } from "./file-fields.js";
import { HOOK_FIELDS } from "./hook-fields.js";
import { JUDGE_FIELDS } from "./judge-fields.js";
import { TRANSCRIPT_FIELDS } from "./transcript-fields.js";
import type { FieldDefault } from "./field-default.js";

export { WEIGHT } from "./field-default.js";

/** What a field holds, which decides how loading a case parses it. */
export type FieldType =
  | "text"
  | "regex"
  | "flags"
  | "path"
  | "glob"
  | "kind"
  | "int"
  | "count"
  | "unit"
  | "signed"
  | "number"
  | "bool"
  | "enum"
  | "texts"
  | "tags"
  | "slug"
  | "variants"
  | "turns"
  | "answers"
  | "rubric"
  | "harnesses"
  | "envvars"
  | "needs"
  | "steps"
  | "matcher"
  | "matchers"
  | "vias"
  | "by"
  | "scope"
  | "object";

/** One field of a check, or one top-level key of a case file. */
export interface FieldDef {
  type: FieldType;
  /** What the field holds, in one sentence for the docs. */
  meaning: string;
  /** What the rules apply when the field is absent. Absent here: the field has no default, which `meaning` may explain. */
  default?: FieldDefault;
  /** The allowed words of an `enum`. */
  values?: readonly string[];
  /** What an error message says the value must be, where the type's own wording is too general. */
  expected?: string;
  /** For a `matcher` or `matchers`: the keys it takes besides the matcher keys, each with its own definition. */
  extras?: Record<string, FieldDef>;
}

/** What a parser knows about the value it reads. */
export interface FieldAt {
  /** Names the file, and the check in it, in an error message. */
  where: string;
  /** Names what the key belongs to in an error message: a check type, or "a case". */
  owner: string;
  /** Every key of the same object, so that a parser can read the keys it depends on, such as `flags`. */
  siblings: Record<string, unknown>;
}

/** Reads one value of a field type. */
export type FieldParser = (
  value: unknown,
  at: FieldAt & { name: string; def: FieldDef },
) => unknown;

/** How strict loading is about the keys it does not know. */
export interface Mode {
  /** Drop an unknown key and warn instead of failing. */
  lenient: boolean;
  /** Called with a line of text for each key that lenient loading drops. */
  warn?: (text: string) => void;
}

// What each field holds, in one sentence. `options` is here too: only a decision check takes it. The docs list the
// fields from this table, in this order.
export const FIELDS: Record<string, FieldDef> = {
  skill: { type: "text", meaning: "The name of a skill." },
  pattern: { type: "regex", meaning: "A regular expression." },
  text: {
    type: "text",
    meaning: "Text to look for. The match is exact and case-sensitive.",
  },
  kind: {
    type: "kind",
    meaning: "What the tool does, with the same word in every harness.",
  },
  name: {
    type: "regex",
    meaning: "A regular expression for the harness's own tool name.",
  },
  inputMatches: {
    type: "regex",
    meaning: "A regular expression for the tool call's input, written as JSON.",
  },
  flags: {
    type: "flags",
    meaning: "The flags of the check's regular expressions.",
  },
  ...CALL_FIELDS,
  ...TRANSCRIPT_FIELDS,
  ...HOOK_FIELDS,
  ...FILE_FIELDS,
  ...COMMAND_FIELDS,
  ...JUDGE_FIELDS,
  question: { type: "text", meaning: "A question about the final answer." },
  expect: {
    type: "enum",
    values: ["yes", "no"],
    meaning:
      'The answer that scores 1 for a yes or no question: "yes" or "no".',
  },
  options: {
    type: "answers",
    expected:
      "an object of at least two named answers, each with a number from 0 to 1",
    meaning:
      "An object of at least two answers, each with a number from 0 to 1 that says what the answer is worth.",
  },
  ...NEED_FIELDS,
};

/** The fields whose value is a regular expression, in the order of `FIELDS`. */
export const REGEX_FIELDS = Object.entries(FIELDS)
  .filter(([, def]) => def.type === "regex")
  .map(([name]) => name);

/** A tag or a variant id: lowercase letters, digits and hyphens, and it does not start with a hyphen. */
export const SLUG_PATTERN = "^[a-z0-9][a-z0-9-]*$";
