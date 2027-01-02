import { block, partsOf } from "./case-parts.js";
import type { Part } from "./case-parts.js";
import type { Case } from "./cases/cases.js";
import { clean } from "./show-text.js";

/** The part of the cases that runs; absent for all of it, prompts included. */
export type Runs = "command checks" | "setup steps" | "judged checks";

const STAGES: Record<Runs, Part["stage"]> = {
  "setup steps": "setup",
  "command checks": "score",
  "judged checks": "judge",
};
const HEADS: Record<Runs | "all", string> = {
  all: "What each case runs. Setup steps and command checks run as you, on this machine.\nPrompts go to an agent that works unattended, with full permissions.",
  "setup steps":
    "The setup steps of each case. They run as you, on this machine.",
  "command checks":
    "The command checks of each case. They run as you, on this machine.",
  "judged checks":
    "What a model is asked about the saved runs. No command of a case runs.",
};
// What the prompts of a question may take together, and the least that each one gets.
const LINES = { all: 60, least: 1 };
const CHARACTERS = { all: 4800, least: 100 };
// A command that fits on a line is written again where it repeats, which takes no more room than a reference to it.
const REPEATED_FROM = 80;
const REPEATED_SHOWN = 40;

/** What is left out of a listing so far. */
interface Left {
  /** The characters cut from prompts, and how many prompts were cut. */
  characters: number;
  prompts: number;
  /** The questions to a judge or a decision model that are not listed. */
  questions: number;
}

const counted = (count: number, one: string): string =>
  `${count.toLocaleString("en-US")} ${one}${count === 1 ? "" : "s"}`;

/**
 * Shares a limit between the prompts.
 * @param limit - What all of them may take, and the least that one gets.
 * @param limit.all - For all prompts.
 * @param limit.least - For one prompt.
 * @param prompts - How many there are.
 * @returns What one prompt may take.
 */
const share = (limit: typeof LINES, prompts: number): number =>
  Math.max(limit.least, Math.floor(limit.all / prompts));

/**
 * Shortens a text that only a model reads.
 * @param text - The prompt.
 * @param prompts - How many prompts share the listing.
 * @param left - What was left out so far; the cut is added to it.
 * @returns The start of the text, and how many characters follow it when it was cut.
 */
function shortened(text: string, prompts: number, left: Left): string {
  const whole = Array.from(text.trimEnd());
  const kept = whole
    .slice(0, share(CHARACTERS, prompts))
    .join("")
    .split("\n")
    .slice(0, share(LINES, prompts))
    .join("\n");
  const cut = whole.length - Array.from(kept).length;
  if (cut === 0) return kept;
  left.characters += cut;
  left.prompts += 1;
  return `${kept.trimEnd()} [... ${counted(cut, "more character")}]`;
}

/**
 * Writes the start of a command that was listed in full before.
 * @param text - The command.
 * @param first - The id of the case that it was listed under.
 * @returns The start, how long the command is, and where it is in full.
 */
const reference = (text: string, first: string): string =>
  `${text
    .split("\n", 1)
    .flatMap((line) => Array.from(line))
    .slice(0, REPEATED_SHOWN)
    .join("")} [the same ${counted(text.length, "character")} as in ${first}]`;

/**
 * Says what a listing does not show, and how to see it.
 * @param left - What was left out.
 * @param files - Whether the listing names files, whose content it does not show.
 * @param show - The command that prints the cases in full.
 * @returns A line for each of the two; none when nothing was left out.
 */
function leftLines(left: Left, files: boolean, show: string): string[] {
  const out = [
    ...(left.characters > 0
      ? [
          `${counted(left.characters, "character")} of ${counted(left.prompts, "prompt")}`,
        ]
      : []),
    ...(left.questions > 0
      ? [`${counted(left.questions, "question")} to a judge`]
      : []),
  ];
  return [
    ...(out.length > 0
      ? [`Not shown: ${out.join(" and ")}. To see all of it: ${show}`]
      : []),
    ...(files
      ? ["The files are not shown. Read them in the folders named above."]
      : []),
  ];
}

/**
 * Lists what cases run, for the person who is about to approve them. Every command is there in full, once. A prompt is
 * shortened when there are many, and the listing counts what it leaves out.
 * @param cases - The cases that are not approved yet.
 * @param runs - The part of them that runs; absent for all of it.
 * @param show - The command that prints the cases in full.
 * @returns The lines, grouped by case. Each character that a terminal would act on or not draw is written out.
 */
export function caseLines(
  cases: Case[],
  runs: Runs | undefined,
  show: string,
): string[] {
  const listed = cases.map((one) => ({
    id: one.id,
    parts: partsOf(one).filter(
      ({ stage }) =>
        runs === undefined || stage === "every" || stage === STAGES[runs],
    ),
  }));
  const all = listed.flatMap(({ parts }) => parts);
  const asked = (part: Part): boolean =>
    runs === undefined && part.stage === "judge";
  const left: Left = {
    characters: 0,
    prompts: 0,
    questions: all.filter(asked).length,
  };
  const prompts = all.filter((part) => part.prose && !asked(part)).length;
  const seen = new Map<string, string>();
  const textOf = (part: Part, id: string): string => {
    if (part.prose) return shortened(part.text, prompts, left);
    const first = seen.get(part.text);
    if (first === undefined) seen.set(part.text, id);
    const long = part.text.length > REPEATED_FROM || part.text.includes("\n");
    return first !== undefined && long
      ? reference(part.text, first)
      : part.text;
  };
  const lines = listed.flatMap(({ id, parts }) => [
    `  ${clean(id)}`,
    ...parts
      .filter((part) => !asked(part))
      .flatMap((part) => block(part.label, textOf(part, id))),
  ]);
  const files = all.some(({ label }) => label === "files");
  return [
    "",
    HEADS[runs ?? "all"],
    "",
    ...lines,
    "",
    ...leftLines(left, files, show),
  ];
}
