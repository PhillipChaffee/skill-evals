import type { Case } from "../cases/cases.js";
import { allChecks } from "../cases/case-checks.js";
import { renderPreamble } from "../history/history.js";
import { stepCommand } from "../setup-steps.js";
import { clean } from "../show-text.js";
import { describeTurn } from "../turns/turn-spec.js";

/**
 * Indents a text under a label.
 * @param label - What the text is.
 * @param text - The text, which may have several lines.
 * @returns The lines, each indented, with the label on the first. A character that a terminal would act on or not draw
 *   is written out, so that the lines show all of the text.
 */
const block = (label: string, text: string): string[] =>
  text
    .trimEnd()
    .split("\n")
    .map((line, at) =>
      at === 0 ? `    ${label}: ${clean(line)}` : `      ${clean(line)}`,
    );

/**
 * Lists what runs on the machine as the operator: the setup steps before the agent and the command checks after
 * it.
 * @param caseDef - A loaded case.
 * @returns A block for each setup step as the shell text that runs it, and each command check.
 */
const commandLines = (caseDef: Case): string[] => [
  ...caseDef.setup.flatMap((step) => block("setup", stepCommand(step))),
  ...allChecks(caseDef).flatMap((check) =>
    check.type === "command" && check.run !== undefined
      ? block("command check", check.run)
      : [],
  ),
];

/**
 * Lists what a case asks a judge or a decision model about the agent's work.
 * @param caseDef - A loaded case.
 * @returns A block for each rubric and each question.
 */
const judgeLines = (caseDef: Case): string[] =>
  allChecks(caseDef).flatMap((check) => {
    if (check.type === "decision") {
      return block("decision check", check.question);
    }
    if (check.type !== "judge") return [];
    const { rubric } = check;
    return block(
      "judge check",
      typeof rubric === "string"
        ? rubric
        : `pass: ${rubric.pass}\nfail: ${rubric.fail}`,
    );
  });

/**
 * Lists what a case sends the agent, and what it runs, for a person who is about to approve it.
 * @param caseDef - A loaded case.
 * @returns One block for each turn, in order, or the one prompt; the history preamble with each of its messages, or a
 *   line that says none is added; then the setup steps and command checks, and what a model is asked to judge.
 */
export function promptLines(caseDef: Case): string[] {
  const sent = caseDef.turns
    ? caseDef.turns.flatMap((turn, index) =>
        block(`turn ${String(index + 1)}`, describeTurn(turn)),
      )
    : block("prompt", caseDef.prompt);
  const history = caseDef.history
    ? block(
        `history: a preamble of ${String(caseDef.history.length)} messages is added in front of the first prompt (the default mode; native mode resumes a seeded session instead)`,
        renderPreamble(caseDef.history),
      )
    : ["    history: no preamble is added"];
  return [
    ...sent,
    ...history,
    ...commandLines(caseDef),
    ...judgeLines(caseDef),
  ];
}
