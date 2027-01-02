import { CASE_KEYS } from "../cases/cases.js";
import { describeDefault } from "../checks/defaults.js";
import type { FieldDef } from "../checks/fields.js";
import { FIELDS } from "../checks/fields.js";
import type { Spec } from "../checks/index.js";
import { CHECKS } from "../checks/index.js";
import { COMMANDS } from "../cli.js";
import { HARNESSES, overrideVar } from "../harnesses/index.js";
import { TOOL_KIND_MEANINGS } from "../harnesses/shared.js";
import {
  BLINDING_ENDINGS,
  DEFAULT_BLINDING_WORDS,
} from "../blinding/blinding.js";
import { ENV_NAME_RULE } from "../env.js";
import { CONFIG_FILE, CONFIG_KEYS } from "../project.js";
import { TURN_KEYS } from "../turns/turn-spec.js";
import { VARIANT_KEYS } from "../variants.js";
import type { Flag, FlagSpec } from "../flags/flags.js";
import { FLAGS } from "../flags/flags.js";
import { commandsTaking, defaultText, flagSyntax, nameWith } from "../usage.js";
import { apiReference } from "./api.js";
import { capabilitiesPage } from "./capabilities-page.js";
import { exitCodesPage } from "./exit-codes-page.js";
import { transcriptPage } from "./transcript-page.js";
import type { ReferencePage } from "./markdown.js";
import { FENCE, code, header, table } from "./markdown.js";

/**
 * Lists the fields of a check type the way the checks table shows them.
 * @param spec - The check type.
 * @returns The required fields, then the ones of which at least one must be set, then the optional ones, then the
 *   type's own note.
 */
function fieldsCell(spec: Spec): string {
  const oneOf = spec.oneOf ?? [];
  const optional = (spec.optional ?? []).filter(
    (field) => !oneOf.includes(field),
  );
  const parts = [
    ...spec.fields.map(code),
    ...(oneOf.length ? [`at least one of ${oneOf.map(code).join(", ")}`] : []),
    ...optional.map((field) => `optional ${code(field)}`),
    ...(spec.precondition ? ["may be listed under `preconditions`"] : []),
  ];
  return [parts.join(", "), ...(spec.note ? [spec.note] : [])].join(". ");
}

/**
 * Lists the rows of the Fields table of the checks page.
 * @returns One row for each field: its name, type, default (generated from the field's `default`) and meaning.
 */
const fieldRows = (): string[][] =>
  Object.entries(FIELDS).map(
    ([field, { type, meaning, default: fallback }]) => [
      code(field),
      code(type),
      fallback === undefined ? "none" : describeDefault(fallback),
      meaning,
    ],
  );

/**
 * Makes the table of a table of keys.
 * @param keys - The keys of a case file, a variant or a turn, each with its type and meaning.
 * @returns A Markdown table with one row for each key.
 */
const keyTable = (keys: Record<string, FieldDef>): string =>
  table(
    ["Key", "Type", "Holds"],
    Object.entries(keys).map(([key, { type, meaning }]) => [
      code(key),
      code(type),
      meaning,
    ]),
  );

const checksPage = (): ReferencePage => ({
  file: "reference/checks.md",
  markdown: `${header(
    {
      title: "Checks",
      description:
        "Every check type a case can hold, with its fields and what it scores.",
    },
    "src/checks/",
  )}

A check is one object in the ${code("checks")} list of a ${code("case.json")}. Every check has a ${code("type")}, and takes an optional ${code("weight")}, a positive number that defaults to 1. [Write a case](../guides/write-a-case.md) shows how to use them.

## Check types

${table(
  ["Check", "Fields", "Scores 1 when"],
  Object.entries(CHECKS).map(([type, spec]) => [
    code(type),
    fieldsCell(spec),
    spec.scores,
  ]),
)}

## Fields

${table(["Field", "Type", "Default", "Holds"], fieldRows())}

## Case file keys

The keys of a ${code("case.json")}. Any other key is a load error, except a key that starts with ${code("x-")} and ${code("$schema")}, a string that points an editor at [the schema](config.md#json-schemas).

${keyTable(CASE_KEYS)}

## Variant keys

The keys of an object in the ${code("variants")} list. A variant needs ${code("id")} and exactly one of ${code("prompt")}, ${code("promptAppend")} and ${code("turns")}. Any other key is a load error, except a key that starts with ${code("x-")}. See [Organise a suite](../guides/organise-a-suite.md#variants).

${keyTable(VARIANT_KEYS)}

## Turn keys

The keys of an object in the ${code("turns")} list of a case or of a variant. A turn needs exactly one of ${code("prompt")}, ${code("invoke")}, ${code("reply")} and ${code("event")}; the first turn must be a ${code("prompt")} or an ${code("invoke")}. Any other key is a load error, except a key that starts with ${code("x-")}. See [Multi-turn cases](../guides/multi-turn.md).

${keyTable(TURN_KEYS)}

## Tool kinds

A ${code("kind")} is one of these words.

${table(
  ["Kind", "Meaning"],
  Object.entries(TOOL_KIND_MEANINGS).map(([kind, meaning]) => [
    code(kind),
    meaning,
  ]),
)}
`,
});

const FLAG_NAMES = Object.keys(FLAGS) as Flag[];

const commandsPage = (): ReferencePage => ({
  file: "reference/commands.md",
  markdown: `${header(
    {
      title: "Commands and flags",
      description:
        "Every command and flag of the skill-evals command line, with its default.",
    },
    "src/cli.ts and src/usage.ts",
  )}

${code("skill-evals --help")} lists the commands, and ${code("skill-evals <command> --help")} shows the flags of one; ${code("-h")} and ${code("skill-evals help <command>")} do the same. ${code("skill-evals --version")} or ${code("-v")} prints the version. Each prints on standard output and exits 0, and help wins over every other flag. A command or a flag that does not exist prints one line on standard error, with the closest name when there is one, and exits 2.

## Commands

${table(
  ["Command", "What it does"],
  Object.entries(COMMANDS).map(([name, command]) => [
    code(nameWith(name, command)),
    command.description,
  ]),
)}

## Flags

${table(
  ["Flag", "Commands", "Default", "Meaning"],
  FLAG_NAMES.map((flag) => [
    code(flagSyntax(flag)),
    commandsTaking(COMMANDS, flag).map(code).join(", "),
    defaultText(COMMANDS, flag),
    FLAGS[flag].description,
  ]),
)}

A subject is what a run loads: a directory, a git ref of the project, or ${code("none")}. [Subjects](../concepts/subjects.md) has the details. [Set a pass bar](../guides/pass-bars.md) explains ${code("--min-score")} and the exit codes, and [Decision checks](../guides/decision-checks.md) explains the decision model's flags.
`,
});

/**
 * Finds the flags a config key is the default of.
 * @param key - A key of the config file.
 * @returns The flags that set the option of the same name: one for every key the tool has today.
 */
const flagsOf = (key: string): Flag[] =>
  FLAG_NAMES.filter((flag) => {
    const spec: FlagSpec = FLAGS[flag];
    return (spec.as ?? flag) === key;
  });

// Keys that no flag sets.
const CONFIG_ONLY: Record<string, string> = {
  judgeKeyVar: `The variable that holds the key of the judge API. The agent under test never gets it, unless it is one of that harness's own login variables. Default: ${code("SKILL_EVALS_JUDGE_API_KEY")} when it is set, which no agent ever gets, else ${code("ANTHROPIC_API_KEY")}, which Claude Code also uses and bills.`,
  judgeTimeout: `The seconds one request to the judge API may take. A positive integer. A timeout counts as a failed attempt. Default: 120.`,
  judgeFallbacks: `Ask the judge API to fall back when the model refuses: the ${code("anthropic-beta")} header and ${code('fallbacks: "default"')} in the request. Set it to ${code("false")} for a proxy that rejects them. Default: ${code("true")}.`,
  maxJudgedWeightShare: `The share of a case's total check weight, from 0 to 1, that ${code("judge")} and ${code("decision")} checks may carry before ${code("validate")} warns. Default: 0.5.`,
  env: `Names of environment variables the harness gets besides the allowlist. ${ENV_NAME_RULE} Anything else is an error.`,
  subjectExclude: `Globs, relative to the subject, of paths that a run never gets: they are left out of its copy, besides what git ignores, ${code(".git")}, ${code("node_modules")}, the cases directory and the output directory. ${code("*")} matches within one directory, ${code("**")} matches any depth, ${code("?")} one character, and ${code("{a,b}")} either. See [Subjects](../concepts/subjects.md).`,
  subjectInclude: `Globs, relative to the subject, of files that a run gets although git ignores them, such as a script that a build writes. Outside a git repository, and for ${code("node_modules")}, it brings back what is left out there. The syntax is that of ${code("subjectExclude")}, which wins when both match. A git ref never has an ignored file, so the comparison shows the file on one side only. See [Subjects](../concepts/subjects.md).`,
  sandboxExpose: `Absolute paths that ${code("--sandbox")} binds back, read-only, into the directories it hides (your home, the temp directories, ${code("/run")}, the cases, output and project directories), for a layout it does not know: a Node or harness install in an unusual place, a certificate file, a resolver socket. Each path must exist, and none may be or hold your real home or the cases directory. A path outside the hidden directories is already visible and is left alone. See [Safety](../safety.md).`,
  rules: `A directory of the subject, such as ${code('"rules"')}, whose files are its rules. An adapter with the ${code("rules")} capability installs them the way its harness reads them, and the run record keeps what it installed. The path must stay inside the subject and may hold no link. The ${code("none")} subject has no rules. See [Rules, hooks and preconditions](../guides/rules-hooks-preconditions.md).`,
  blindingWords: `The words that hint to the agent that it is being tested, which ${code("validate")} looks for in prompts, turns, history, mock MCP servers, the variables a case sets and the names of files, and which every ${code("run")} and ${code("score")} looks for in the temp directory, the environment variable names and the workspace paths. Each is a root that matches with an optional ending, as a run of letters: ${code("evaluat")} finds evaluate, evaluation and evaluator, and ${code("test")} finds test, tests, ${code("test_parse")}, ${code("RunTest")} and ${code("test2")}, but not contest, latest or attestation. The endings are ${BLINDING_ENDINGS.map((ending) => code(ending)).join(", ")}. The list replaces the default, so list every word you want. Each entry is lowercase letters, digits and hyphens, starting with a letter; anything else is a usage error. The default words are: ${DEFAULT_BLINDING_WORDS.map((word) => code(word)).join(", ")}. A hit in a case is a warning; a hit in the temp directory or in an environment variable name ends the command with exit 2, and the fix is to set ${code("TMPDIR")}, rename the variable or set this key. A case may silence words for itself with ${code("x-unblinded")}; a variant's replaces the case's. See [Write a case](../guides/write-a-case.md).`,
  instructionFile: `A file of the subject, such as ${code('"AGENTS.md"')}, that the harness reads as its instructions. It is installed with the rules, and its text counts as rule text for ${code("context_injected")}. The path must stay inside the subject and may not be a link. See [Rules, hooks and preconditions](../guides/rules-hooks-preconditions.md).`,
};

/**
 * Says what a config key does.
 * @param key - A key of the config file.
 * @returns The sentence the config page shows for it: its own text, or the description of the flag it is the default of.
 */
export const configMeaning = (key: string): string =>
  CONFIG_ONLY[key] ??
  flagsOf(key)
    .map((flag) => FLAGS[flag].description)
    .join(" ");

/**
 * Writes the config reference page from the code's config tables.
 * @returns The generated `reference/config.md` page.
 */
export const configPage = (): ReferencePage => ({
  file: "reference/config.md",
  markdown: `${header(
    {
      title: "Config file",
      description: `Keys, types, and command-line flags for ${CONFIG_FILE}.`,
    },
    "src/project.ts",
  )}

${code(CONFIG_FILE)} sets defaults for a project. A command-line flag overrides the value in the file. This example sets three runs per case and subject.

${FENCE}json
{
  "$schema": "./node_modules/skill-evals/schema/config.schema.json",
  "reps": 3
}
${FENCE}

## Configuration keys

${table(
  ["Key", "Type", "CLI flag", "Meaning"],
  Object.entries(CONFIG_KEYS).map(([key, type]) => [
    code(key),
    type,
    flagsOf(key)
      .map((flag) => code(flagSyntax(flag)))
      .join(", ") || "none",
    configMeaning(key),
  ]),
)}

By default, the CLI searches the project for folders named ${code("skills")} and reads the ${code("evals/")} folder of each skill in them. Setting ${code("cases")} replaces automatic discovery: it takes one path or a list of paths relative to the project root, and each must be a skill's ${code("evals/")} folder. Every key is optional. An unknown key, an incorrect type, or invalid JSON gives exit code 2.

A cost limit needs cost data for the whole run. ${code("maxCost")} cannot be used with decision checks, an API judge, or a harness that omits cost.

## JSON Schemas

The example above uses the configuration schema from the installed package. A case in ${code("skills/greet/evals/morning/")} uses ${code('"$schema": "../../../../node_modules/skill-evals/schema/case.schema.json"')}.

Both schemas describe names and types. ${code("npx skill-evals validate")} also checks relationships between fields, such as whether a prompt file exists. [Case file keys](checks.md#case-file-keys).
`,
});

const ISOLATED = code("--isolated");

const harnessesPage = (): ReferencePage => ({
  file: "agents/harnesses.md",
  markdown: `${header(
    {
      title: "Harnesses",
      description:
        "The coding agents skill-evals can run, in the order it prefers them.",
    },
    "src/harnesses/index.ts",
  )}

A harness runs a coding agent through a command-line program or a local SDK. ${code("run")} and ${code("score")} use the first installed harness in this order when you do not name one with ${code("--harness")}.

${table(
  ["Order", "Id", "Executable", "Variable that names another executable"],
  HARNESSES.map((harness, index) => [
    String(index + 1),
    code(harness.id),
    code(harness.bin),
    code(overrideVar(harness)),
  ]),
)}

[How each harness is started](how-they-run.md) says why the order is what it is and when to set the variable. [What was verified](verified.md) says how far each adapter is proven.

## Isolation

${ISOLATED} starts the harness with nothing loaded but the subject, and invalidates a run whose own report of what it loaded shows anything else. The ${code("isolated")} capability means that the adapter does the first and proves the second from its report, so ${ISOLATED} needs ${code("loadedReport")} too. A harness without both is a usage error that names it, raised before a run starts. Flags are never trusted, and a harness that should report its plugins and skills but does not makes the run invalid with ${code("the harness did not report what it loaded")}. Under ${ISOLATED} the judge, which loads nothing, must have both capabilities too, gets the same switches, and what it reports is held to the same rule.

${table(
  [
    "Harness",
    "Switches added by --isolated",
    "What the report proves",
    "Not proven",
  ],
  HARNESSES.flatMap((harness) =>
    harness.isolation
      ? [
          [
            code(harness.id),
            [
              code(harness.isolation.args.join(" ")),
              ...Object.entries(harness.isolation.env).map(([name, value]) =>
                code(`${name}=${value}`),
              ),
            ].join(" "),
            harness.isolation.proves,
            harness.isolation.notProven,
          ],
        ]
      : [],
  ),
)}

${HARNESSES.flatMap((harness) =>
  harness.isolation
    ? [
        `### What ${code(harness.id)} does with these switches\n\n${harness.isolation.notes}`,
      ]
    : [
        `### ${code(harness.id)}\n\nCannot run with ${ISOLATED}. ${harness.isolationGap ?? "It has not been proven to load nothing but the subject."}`,
      ],
).join("\n\n")}
`,
});

const apiPage = (): ReferencePage => ({
  file: "reference/api.md",
  markdown: `${header(
    {
      title: "API",
      description:
        "Everything the skill-evals package exports, with its options and result types.",
    },
    "the doc comments of what src/index.ts exports",
  )}

${FENCE}js
import { evaluate, loadCases, HARNESSES } from "skill-evals";
${FENCE}

[Use it from code](../guides/from-code.md) shows an evaluation from start to end. The package ships type declarations, so everything on this page is typed in TypeScript.

${apiReference()}`,
});

/**
 * Writes every reference page from the tables and the doc comments in the code.
 * @returns The pages: checks, commands and flags, the exit codes, the config file, the API, the harnesses, the capabilities, and the transcript.
 */
export const referencePages = (): ReferencePage[] => [
  checksPage(),
  commandsPage(),
  exitCodesPage(),
  configPage(),
  apiPage(),
  harnessesPage(),
  capabilitiesPage(),
  transcriptPage(),
];
