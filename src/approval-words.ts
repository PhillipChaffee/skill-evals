import type { Runs } from "./approval-cases.js";
import { caseLines } from "./approval-cases.js";
import type { Case } from "./cases/cases.js";
import { clean } from "./show-text.js";
import type { Code } from "./subject/subject-code.js";
import { namesOf } from "./subject/subject-code.js";

/** What is about to happen that someone must have agreed to. */
export interface Approval {
  /** Every directory that holds cases. */
  casesDirs: string[];
  /** The cases that are about to run. */
  cases: Case[];
  /** The project's config file, which is part of what is approved. */
  configFile?: string | null;
  /** The part of the cases that runs; absent for all of it, prompts included. */
  runs?: Runs | undefined;
  /** What the options give away of this machine, one line each, from `exposureLines`. */
  exposes?: string[] | undefined;
  /**
   * The code that the subjects hold. Each file is approved on its own, so that a question names only what is new. Text
   * such as SKILL.md is not part of it: a question for each edit would be answered without reading.
   */
  code?: Code;
}

/** What is not approved yet. */
interface Unseen {
  /** The cases that are new or changed; empty when only code is. */
  unseen: Case[];
  /** The files of code that are new or changed. */
  code: string[];
  /** True to leave --cases out, because the search or the config file finds the same folders again. */
  automatic: boolean;
  /** How the reader starts this program, from `programName`. */
  program: string;
}

/**
 * Writes the command that shows what is about to run.
 * @param casesDirs - Every directory that holds cases.
 * @param asked - How the reader starts the program, and whether it finds the directories itself.
 * @returns The command line.
 */
const showCommand = (casesDirs: string[], asked: Unseen): string =>
  clean(
    [
      `${asked.program} list`,
      ...(asked.automatic ? [] : casesDirs).map((dir) => `--cases ${dir}`),
      "--show-prompts",
    ].join(" "),
  );

/**
 * Words the last line of a question.
 * @param count - How many cases are about to run.
 * @param runs - The part of them that runs; absent for all of it.
 * @returns "Run these 2 cases? [y/N] ".
 */
function lastLine(count: number, runs: Runs | undefined): string {
  const cases = count === 1 ? "this case" : `these ${String(count)} cases`;
  return `Run ${runs === undefined ? "" : `the ${runs} of `}${cases}? [y/N] `;
}

/**
 * Words the question, and the refusal where no one can answer it.
 * @param what - What is about to happen.
 * @param asked - What of it is not approved yet.
 * @returns Both texts. The question lists what runs, then what the options give away and the code of the skills, and
 *   asks on its last line. The refusal is short.
 */
export function wordsOf(
  what: Approval,
  asked: Unseen,
): { question: string; refusal: string } {
  const { runs, exposes = [], cases } = what;
  const { unseen } = asked;
  const onlyCode = unseen.length === 0;
  const code = clean(namesOf(asked.code));
  const named = clean(what.casesDirs.join(", "));
  const show = showCommand(what.casesDirs, asked);
  const risks = [
    ...(code === ""
      ? []
      : [
          `the skills under test hold code that the agent can run with full permissions${onlyCode ? ", new or changed since you approved them" : ""}: ${code}`,
        ]),
    ...exposes,
  ];
  const before = cases.length - unseen.length;
  const question = [
    ...(onlyCode ? [] : caseLines(unseen, runs, show)),
    ...risks.map((line) => `- ${line}`),
    ...(code === ""
      ? []
      : [
          "A change to this code asks again. A change to text, such as SKILL.md, does not.",
        ]),
    ...(onlyCode
      ? []
      : [
          `${named} has not been approved${before === 0 ? "" : ` for ${unseen.length === 1 ? "this case" : `these ${String(unseen.length)} cases`}; you approved ${String(before)} more before`}.`,
        ]),
    lastLine(cases.length, runs),
  ].join("\n");
  const first =
    runs === undefined
      ? ["its prompts run unattended with full permissions"]
      : runs === "judged checks"
        ? []
        : [`its ${runs} run as you, on this machine`];
  return {
    question,
    refusal: onlyCode
      ? `${risks.join("; ")}. Read the code, then run again with --yes`
      : `${named} has not been approved: ${[...first, ...risks].join("; ")}. Read them with "${show}", then run again with --yes`,
  };
}
