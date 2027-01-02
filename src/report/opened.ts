import type { Evaluation } from "../evaluate.js";

/**
 * Lists the cases in which an agent read a skill that its side does not have.
 * @param evaluation - What `evaluate` returned.
 * @returns One line for each harness, case and subject with such a run: how many of its runs read which skills.
 */
export function openedLines(evaluation: Evaluation): string[] {
  const groups = new Map<string, { runs: number; skills: Set<string> }>();
  const totals = new Map<string, number>();
  for (const record of evaluation.records) {
    const { harness, caseId, subject, openedSkills } = record;
    const key = `${harness} ${caseId}: the agent of ${subject.toUpperCase()}`;
    totals.set(key, (totals.get(key) ?? 0) + 1);
    if (openedSkills === undefined) continue;
    const group = groups.get(key) ?? { runs: 0, skills: new Set() };
    for (const skill of openedSkills) group.skills.add(skill);
    groups.set(key, { ...group, runs: group.runs + 1 });
  }
  return [...groups].map(
    ([key, { runs, skills }]) =>
      `${key} read ${[...skills].join(", ")} in ${String(runs)} of ${String(totals.get(key) ?? 0)} runs`,
  );
}

/**
 * Says what those runs mean for the comparison.
 * @param evaluation - What `evaluate` returned.
 * @returns The explanation, with `--sandbox` when the command ran without it.
 */
export const openedNote = (evaluation: Evaluation): string =>
  `These runs were made without the skill, and their agent found it on this computer and read it. They count, so the comparison can show less than what the skill does.${evaluation.meta.sandbox === undefined ? " On Linux, --sandbox hides the project, your home and the temp directories from the agent." : ""}`;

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
        "## Runs without the skill that read it",
        "",
        openedNote(evaluation),
        "",
        ...lines.map((line) => `- ${line}`),
      ];
}
