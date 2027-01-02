import type { Partition } from "../applicability.js";
import { allChecks } from "../cases/case-checks.js";
import type { Case } from "../cases/cases.js";
import type { Prepared } from "../prepare.js";
import type { CheckResult } from "../run/run-plan.js";
import { UsageError } from "../scope.js";
import type { Side } from "./fair-checks.js";
import { fairCase } from "./fair-checks.js";

// A comparison of two subjects has none to spare.
const PAIR = 2;

/**
 * Lists why the checks of a case do not count, when none of them does.
 * @param caseDef - The case as the harness runs it.
 * @param sides - The subjects that are compared.
 * @returns Each reason once; null when a check counts, for a case without checks, and for one subject.
 */
function whyNone(caseDef: Case, sides: readonly Side[]): string[] | null {
  const results = allChecks(fairCase(caseDef, sides, "")) as Partial<
    Pick<CheckResult, "notCounted">
  >[];
  const reasons = results.flatMap(({ notCounted }) => notCounted ?? []);
  return results.length === 0 || reasons.length < results.length
    ? null
    : [...new Set(reasons)];
}

/**
 * Finds why a case has nothing to compare.
 * @param caseDef - The case as the harness runs it.
 * @param sides - The subjects that are compared.
 * @returns The reason when none of its checks counts, with what the user can do; null when one does, and for one
 *   subject.
 */
export function nothingToCompare(
  caseDef: Case,
  sides: readonly Side[],
): string | null {
  const reasons = whyNone(caseDef, sides);
  if (reasons === null) return null;
  const spare = sides.find(
    (side) =>
      sides.length > PAIR &&
      whyNone(
        caseDef,
        sides.filter((other) => other !== side),
      ) === null,
  );
  const advice =
    spare === undefined
      ? "To measure this case on one subject, use `skill-evals score`"
      : `To compare the others on this case, leave ${spare.label} out of --subjects`;
  return `nothing to compare: ${reasons.join("; ")}. ${advice}`;
}

/**
 * Takes the cases with nothing to compare out of what each harness runs, since their runs would cost money and give no
 * answer. They join the cases that are not applicable.
 * @param parts - What each harness runs.
 * @param sides - The subjects that are compared.
 * @returns The cases that stay, and the others with the reason; the parts as they were when every case stays.
 * @throws {UsageError} When no case stays on any harness, with the reason of each.
 */
export function comparableOnly(
  parts: Partition,
  sides: readonly Side[],
): Partition {
  const left: Partition["notApplicable"] = [];
  const ran = Object.fromEntries(
    Object.entries(parts.ran).map(([harness, cases]) => [
      harness,
      cases.filter((caseDef) => {
        const reason = nothingToCompare(caseDef, sides);
        if (reason === null) return true;
        left.push({ harness, caseId: caseDef.id, missing: [], reason });
        return false;
      }),
    ]),
  );
  if (left.length === 0) return parts;
  if (Object.values(ran).every((cases) => cases.length === 0)) {
    throw new UsageError(
      `no case can be compared:\n${[...new Set(left.map(({ caseId, reason }) => `- ${caseId}: ${reason}`))].join("\n")}`,
    );
  }
  return { ...parts, ran, notApplicable: [...parts.notApplicable, ...left] };
}

/**
 * Limits a command to the cases that compare its subjects, once the subjects are resolved and it is known which skills
 * each one has.
 * @param prepared - What `prepare` returned.
 * @param sides - The resolved subjects.
 * @returns The same command over those cases.
 * @throws {UsageError} When there are none.
 */
export const comparable = (
  prepared: Prepared,
  sides: readonly Side[],
): Prepared => ({
  ...prepared,
  context: {
    ...prepared.context,
    parts: comparableOnly(prepared.context.parts, sides),
  },
});
