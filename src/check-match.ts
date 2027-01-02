import { withDefaults } from "./checks/defaults.js";
import type { Check } from "./checks/index.js";
import { CHECKS } from "./checks/index.js";
import type { CheckResult } from "./run/run-plan.js";

// Every field that a run adds to a check; the type fails to compile when `CheckResult` gains one that is not here.
const ADDED_BY_A_RUN: Record<Exclude<keyof CheckResult, keyof Check>, true> = {
  score: true,
  reason: true,
  judgedBy: true,
  ballots: true,
  probabilities: true,
  command: true,
  notScored: true,
  notCounted: true,
};

/** The fields of a check result that are not the check's own. */
export const RESULT_FIELDS: ReadonlySet<string> = new Set(
  Object.keys(ADDED_BY_A_RUN),
);

/**
 * Writes a value as JSON with the keys of every object in order, so that two equal values give one text.
 * @param value - Any JSON value.
 * @returns The text.
 */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, inner: unknown) =>
    inner !== null && typeof inner === "object" && !Array.isArray(inner)
      ? Object.fromEntries(
          Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : 1)),
        )
      : inner,
  );

/**
 * Names a check by everything the case file says about it, with each default written out, and by nothing a run added.
 * @param check - A check of a case, or its result in a stored run.
 * @returns A text that two checks share only when every field of theirs is equal once defaults are filled in.
 */
const identityOf = (check: Check): string =>
  canonical(
    Object.fromEntries(
      Object.entries(withDefaults(check, CHECKS[check.type])).filter(
        ([name]) => !RESULT_FIELDS.has(name),
      ),
    ),
  );

/**
 * Pairs the checks of one list with those of another. Two checks match when every field of the case file is equal in
 * both once each default is written out, so a field set to its default is no change; checks that are equal pair by
 * position: the first with the first, the second with the second.
 * @param from - The checks of one side, such as an earlier run's.
 * @param to - The checks of the other side.
 * @returns For each check of `to`, the index of its match in `from`; null when `from` has none.
 */
export function matchChecks(from: Check[], to: Check[]): (number | null)[] {
  const slots = new Map<string, number[]>();
  for (const [index, check] of from.entries()) {
    const key = identityOf(check);
    slots.set(key, [...(slots.get(key) ?? []), index]);
  }
  const used = new Map<string, number>();
  return to.map((check) => {
    const key = identityOf(check);
    const nth = used.get(key) ?? 0;
    used.set(key, nth + 1);
    return slots.get(key)?.[nth] ?? null;
  });
}
