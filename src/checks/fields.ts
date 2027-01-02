import { CALL_FIELDS } from "./call-fields.js";
import { COMMAND_FIELDS } from "./command-fields.js";
import { NEED_FIELDS } from "./need-fields.js";
import { FILE_FIELDS } from "./file-fields.js";
import { HOOK_FIELDS } from "./hook-fields.js";
import { JUDGE_FIELDS } from "./judge-fields.js";
import { TRANSCRIPT_FIELDS } from "./transcript-fields.js";
import type { FieldDefault } from "./field-default.js";
import type { By } from "../agents.js";
import type { Need } from "../capabilities.js";
import type { ToolKind } from "../harnesses/shared.js";
import type { ToolMatcher } from "../matchers.js";
import type { SetupStep } from "../setup-steps.js";
import type { SkillVia } from "../skill-events.js";
import type { Rubric } from "./judge-fields.js";
import type { Scope } from "./transcript-slice.js";

export { WEIGHT } from "./field-default.js";

/** What each field type holds once its parser has read it. A type that is added here needs a parser in `PARSERS`. */
export interface FieldValues {
  text: string;
  regex: string;
  flags: string;
  path: string;
  glob: string;
  kind: ToolKind;
  int: number;
  count: number;
  unit: number;
  signed: number;
  number: number;
  bool: boolean;
  enum: string;
  texts: string[];
  tags: string[];
  slug: string;
  variants: Record<string, unknown>[];
  turns: Record<string, unknown>[];
  answers: Record<string, unknown>;
  rubric: Rubric;
  harnesses: string[];
  envvars: Record<string, string>;
  needs: Need[];
  steps: SetupStep[];
  matcher: ToolMatcher;
  matchers: ToolMatcher[];
  vias: SkillVia | SkillVia[];
  by: By;
  scope: Scope;
  object: Record<string, unknown>;
}

/** What a field holds, which decides how loading a case parses it. */
export type FieldType = keyof FieldValues;

/** What one field holds: the value of its type, narrowed to the field's `values` and widened by its `extras`. */
export type ValueOf<Def extends FieldDef> = Def extends {
  type: "enum";
  values: readonly (infer Word)[];
}
  ? Word
  : Def extends { type: "texts"; values: readonly (infer Word)[] }
    ? Word[]
    : Def extends {
          type: "matcher";
          extras: infer Extras extends Record<string, FieldDef>;
        }
      ? ToolMatcher & FieldsOf<Extras>
      : FieldValues[Def["type"]];

/** The object that a table of keys describes: each key may be left out, and holds its field's value when it is not. */
type FieldsOf<Defs extends Record<string, FieldDef>> = {
  [Key in keyof Defs]?: ValueOf<Defs[Key]>;
};

/** Reads one key of an object with its type's parser; undefined when the object leaves the key out. */
export type Reader<Defs extends Record<string, FieldDef>> = <
  Key extends keyof Defs,
>(
  key: Key,
) => ValueOf<Defs[Key]> | undefined;

/** One field of a check, or one top-level key of a case file. */
export interface FieldDef {
  type: FieldType;
  /** What the field holds, in one sentence for the docs. */
  meaning: string;
  /** What the rules apply when the field is absent. Absent here: the field has no default, which `meaning` may explain. */
  default?: FieldDefault;
  /** The allowed words of an `enum`, written `as const` so that the value is typed as one of them. */
  values?: readonly string[];
  /** What an error message says the value must be, where the type's own wording is too general. */
  expected?: string;
  /** True for a field that is also a key of a matcher, which means the same there. */
  matcher?: true;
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

/** Reads one value of a field type, whose TypeScript type is `Value`. */
export type FieldParser<Value = unknown> = (
  value: unknown,
  at: FieldAt & { name: string; def: FieldDef },
) => Value;

/** How strict loading is about the keys it does not know. */
export interface Mode {
  /** Drop an unknown key and warn instead of failing. */
  lenient: boolean;
  /** Called with a line of text for each key that lenient loading drops. */
  warn?: (text: string) => void;
}

// What each field holds, in one sentence. `options` is here too: only a decision check takes it. The docs list the
// fields from this table, in this order.
const CHECK_FIELDS = {
  skill: { type: "text", meaning: "The name of a skill." },
  pattern: { type: "regex", meaning: "A regular expression." },
  text: {
    type: "text",
    meaning: "Text to look for. The match is exact and case-sensitive.",
  },
  kind: {
    type: "kind",
    matcher: true,
    meaning: "What the tool does, with the same word in every harness.",
  },
  name: {
    type: "regex",
    matcher: true,
    meaning: "A regular expression for the harness's own tool name.",
  },
  inputMatches: {
    type: "regex",
    matcher: true,
    meaning: "A regular expression for the tool call's input, written as JSON.",
  },
  flags: {
    type: "flags",
    matcher: true,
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
    values: ["yes", "no"] as const,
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
} satisfies Record<string, FieldDef>;

/** Each field of a check with its own definition, from which the types of a check's values are made. */
export type CheckFieldDefs = typeof CHECK_FIELDS;
/** The same table for code that looks a field up by a name that only a run knows. */
export const FIELDS: Record<string, FieldDef> = CHECK_FIELDS;

/** The fields that a check may carry besides its type and its weight; which ones it takes depends on the type. */
export type CheckFields = FieldsOf<CheckFieldDefs>;

/** The fields whose value is a regular expression, in the order of `FIELDS`. */
export const REGEX_FIELDS = Object.entries(FIELDS)
  .filter(([, def]) => def.type === "regex")
  .map(([name]) => name);

/** A tag or a variant id: lowercase letters, digits and hyphens, and it does not start with a hyphen. */
export const SLUG_PATTERN = "^[a-z0-9][a-z0-9-]*$";
