import type { Evaluation } from "../evaluate.js";

/**
 * Counts the verdicts that another model gave than the one that was asked, as a server-side fallback does.
 * @param evaluation - What `evaluate` returned.
 * @returns The section, or nothing when every verdict came from the model that was asked, or from a judge that names
 *   none. A dated name of the model that was asked, such as `<model>-20260101`, is that model.
 */
export function judgedBySection(evaluation: Evaluation): string[] {
  const counts = new Map<string, number>();
  for (const { caseId, checks } of evaluation.records) {
    const asked =
      evaluation.caseMeta[caseId]?.judgeModel ?? evaluation.meta.judge?.model;
    if (!asked) continue;
    for (const model of checks.flatMap(({ judgedBy = [] }) => judgedBy)) {
      if (model.startsWith(asked)) continue;
      const line = `by ${model}, when ${asked} was asked`;
      counts.set(line, (counts.get(line) ?? 0) + 1);
    }
  }
  return counts.size === 0
    ? []
    : [
        "",
        "## Judged by another model",
        "",
        "The judge API answered with another model than the one that was asked, which it does when that one refuses. `judgeFallbacks: false` turns this off.",
        "",
        ...[...counts].map(
          ([line, count]) => `- ${String(count)} checks judged ${line}`,
        ),
      ];
}
