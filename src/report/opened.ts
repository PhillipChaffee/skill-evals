import type { Evaluation } from "../evaluate.js";
import type { RunRecord } from "../run/run.js";

/**
 * Lists the cases in which an agent read a skill of a name that its side does not have.
 * @param evaluation - What `evaluate` returned.
 * @returns One line for each harness, case and subject with such a run: how many of its runs read which skills.
 */
export function openedLines(evaluation: Evaluation): string[] {
  const groups = new Map<string, RunRecord[]>();
  const { records } = evaluation;
  for (const record of records) {
    if (record.openedSkills === undefined) continue;
    const { harness, caseId, subject } = record;
    const key = JSON.stringify([harness, caseId, subject]);
    groups.set(key, [...(groups.get(key) ?? []), record]);
  }
  return [...groups].map(([key, opened]) => {
    const [harness, caseId, subject] = JSON.parse(key) as string[];
    const all = records.filter(
      (one) =>
        one.harness === harness &&
        one.caseId === caseId &&
        one.subject === subject,
    );
    const names = new Set(opened.flatMap((one) => one.openedSkills ?? []));
    return `${String(harness)} ${String(caseId)}: the agent of ${String(subject).toUpperCase()} read a skill named ${[...names].join(" and ")} in ${String(opened.length)} of ${String(all.length)} runs`;
  });
}

/**
 * Says what those runs mean for the comparison.
 * @param evaluation - What `evaluate` returned.
 * @returns The explanation, with `--sandbox` when the command ran without it.
 */
export const openedNote = (evaluation: Evaluation): string =>
  `The agent was not given the skill, and it found one of that name on this computer and read it: a copy of yours, or another one. The runs count, so the comparison is weaker than it looks.${evaluation.meta.sandbox === undefined ? " On Linux, --sandbox hides the project, your home and the temp directories from the agent." : ""}`;

/**
 * Warns of the runs whose agent read a skill that its side does not have.
 * @param evaluation - What `evaluate` returned.
 * @returns The section, or nothing when there is no such run.
 */
export function openedSection(evaluation: Evaluation): string[] {
  const lines = openedLines(evaluation);
  return lines.length === 0
    ? []
    : [
        "",
        "## Runs without the skill that found one of its name",
        "",
        openedNote(evaluation),
        "",
        ...lines.map((line) => `- ${line}`),
      ];
}
