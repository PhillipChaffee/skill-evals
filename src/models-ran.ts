import type { RunRecord } from "./run/run-plan.js";

/**
 * Lists the models that answered, which an alias such as `sonnet`, or no `--model` at all, does not tell.
 * @param records - The runs.
 * @returns For each harness whose runs name a model, every name, first seen first.
 */
export function modelsRan(
  records: Pick<RunRecord, "harness" | "model">[],
): Map<string, Set<string>> {
  const found = new Map<string, Set<string>>();
  for (const { harness, model } of records) {
    if (model == null) continue;
    found.set(harness, (found.get(harness) ?? new Set()).add(model));
  }
  return found;
}

/**
 * Warns when the runs of one harness were answered by more than one model, as after a `--resume` across a release.
 * @param records - The runs, reused ones too.
 */
export function warnModelsMixed(records: RunRecord[]): void {
  for (const [harness, models] of modelsRan(records)) {
    if (models.size <= 1) continue;
    console.error(
      `skill-evals: warning: the runs of ${harness} ran on more than one model: ${[...models].join(", ")}`,
    );
  }
}

/**
 * Names the model of a command.
 * @param asked - The one that `--model` or the config names; undefined for the harness's default.
 * @param records - The runs.
 * @returns What was asked for, then in brackets every model that answered, unless it is the same one.
 */
export function modelText(
  asked: string | null | undefined,
  records: RunRecord[],
): string {
  const ran = new Set(
    [...modelsRan(records).values()].flatMap((one) => [...one]),
  );
  const name = asked ?? "the harness default";
  ran.delete(name);
  return ran.size === 0 ? name : `${name} (${[...ran].join(", ")})`;
}
