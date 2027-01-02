import { requireBlindingWords } from "./blinding/blinding.js";
import { ENV_NAME_PATTERN, requireEnvNames } from "./env.js";
import { globToRegExp } from "./glob.js";
import { namedHarnesses } from "./harnesses/index.js";
import { HISTORY_MODES } from "./history/history-types.js";
import { isAbsolute } from "node:path";
import type { Config } from "./project.js";
import { FORMATS, reportFormats } from "./report/formats.js";
import { UsageError } from "./scope.js";
import { MAX_TIMEOUT_SECONDS } from "./seconds.js";

/** What the values of one option must be, beyond their type. */
interface Rule {
  /**
   * Refuses a value that no run could use.
   * @param value - What was given, already of the type of the option.
   * @param where - Names the option in the message: the option itself, or the config file and the key.
   * @throws {UsageError} When no run could use the value.
   */
  check: (value: never, where: string) => void;
  /** What the JSON Schema of the config file says of it, as far as a schema can. */
  schema?: Record<string, unknown>;
}

/** The ends of a range of numbers, and how a message words it. */
interface Range {
  least: number;
  most?: number;
  /** True when `least` itself is not allowed. */
  above?: boolean;
  whole?: boolean;
  /** What follows "must be", as in "a positive integer". */
  words: string;
}

/**
 * Makes the rule of a number.
 * @param range - What the number may be.
 * @returns The check and its schema, which say the same.
 */
const number = (range: Range): Rule => {
  const { least, most, above = false, whole = false, words } = range;
  return {
    check(value: number, where) {
      const ok =
        Number.isFinite(value) &&
        (above ? value > least : value >= least) &&
        (most === undefined || value <= most) &&
        (!whole || Number.isInteger(value));
      if (!ok) throw new UsageError(`${where} must be ${words}`);
    },
    schema: {
      ...(whole && { type: "integer" }),
      [above ? "exclusiveMinimum" : "minimum"]: least,
      ...(most !== undefined && { maximum: most }),
    },
  };
};

const count: Rule = number({
  least: 1,
  whole: true,
  words: "a positive integer",
});
const share: Rule = number({
  least: 0,
  most: 1,
  words: "a number from 0 to 1",
});
const seconds: Rule = number({
  least: 1,
  most: MAX_TIMEOUT_SECONDS,
  whole: true,
  words: `a positive integer of seconds, at most ${String(MAX_TIMEOUT_SECONDS)}`,
});
// The bootstrap's generator takes 32 bits.
const MAX_SEED = 4_294_967_295;
const harness: Rule = {
  check(value: string, where) {
    namedHarnesses(value, where);
  },
};

/**
 * Makes the rule of a base URL.
 * @param name - What the URL is, for the message.
 * @returns The check.
 */
const url = (name: string): Rule => ({
  check(value: string, where) {
    if (!URL.canParse(value)) {
      throw new UsageError(`${where}: ${name} is not a URL: ${value}`);
    }
  },
});

const globs: Rule = {
  check(value: string[], where) {
    for (const glob of value) {
      if (glob === "") throw new UsageError(`${where} has an empty glob`);
      globToRegExp(glob);
    }
  },
};

// The one definition of what an option's value may be. The config file, the command line, `evaluate` and the JSON Schema
// all read it, so that `validate` refuses what a run would refuse. An option that is not here takes any value of its type.
const RULES: Partial<Record<keyof Config, Rule>> = {
  harness,
  reps: count,
  jobs: count,
  retries: number({ least: 0, whole: true, words: "a non-negative integer" }),
  maxCost: number({
    least: 0,
    above: true,
    words: "a positive number of US dollars",
  }),
  maxDuration: number({
    least: 0,
    above: true,
    words: "a positive number of minutes",
  }),
  judgeHarness: harness,
  judgeApi: {
    check(value: string, where) {
      if (value !== "anthropic") {
        throw new UsageError(`${where} must be "anthropic", got "${value}"`);
      }
    },
    schema: { enum: ["anthropic"] },
  },
  judgeUrl: url("the judge URL"),
  judgeTimeout: seconds,
  decisionUrl: url("the decision URL"),
  decisionTimeout: seconds,
  minScore: share,
  minDelta: number({ least: -1, most: 1, words: "a number from -1 to 1" }),
  seed: number({
    least: 1,
    most: MAX_SEED,
    whole: true,
    words: `a positive integer up to ${String(MAX_SEED)}`,
  }),
  maxInvalid: share,
  maxJudgedWeightShare: share,
  report: {
    check(value: string[], where) {
      reportFormats({ report: value }, where);
    },
    schema: { minItems: 1, items: { enum: Object.keys(FORMATS) } },
  },
  historyMode: {
    check(value: string, where) {
      if (!HISTORY_MODES.some((mode) => mode === value)) {
        throw new UsageError(
          `${where} must be one of ${HISTORY_MODES.join(", ")}, not "${value}"`,
        );
      }
    },
    schema: { enum: [...HISTORY_MODES] },
  },
  env: {
    check: requireEnvNames,
    schema: { items: { type: "string", pattern: ENV_NAME_PATTERN } },
  },
  subjectExclude: globs,
  subjectInclude: globs,
  sandboxExpose: {
    check(value: string[], where) {
      const bad = value.find((one) => !isAbsolute(one));
      if (bad !== undefined) {
        throw new UsageError(`${where} needs absolute paths, not "${bad}"`);
      }
    },
  },
  blindingWords: { check: requireBlindingWords },
};

// The rule of an option, whose name may be any text.
const ruleOf = (option: string): Rule | undefined =>
  Object.hasOwn(RULES, option) ? RULES[option as keyof Config] : undefined;

/**
 * Checks the value of one option, whose type is known to be right.
 * @param option - The name, as the config file spells it.
 * @param value - What was given for it.
 * @param where - Names the option in the message. Default: its name.
 * @throws {UsageError} When no run could use the value.
 */
export function requireOption(
  option: string,
  value: unknown,
  where = option,
): void {
  ruleOf(option)?.check(value as never, where);
}

/**
 * Says what the JSON Schema of the config file holds for a key besides its type.
 * @param option - The config key.
 * @returns The keywords; none for a key whose rule a schema cannot word.
 */
export const optionSchema = (option: string): Record<string, unknown> =>
  ruleOf(option)?.schema ?? {};
