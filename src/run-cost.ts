import { knownCost } from "./harnesses/shared.js";
import type { RunRecord } from "./run/run-plan.js";

const DECIMALS = 2;
const CENT = 0.01;

/**
 * Writes a sum of money for a person.
 * @param usd - The sum in dollars.
 * @returns "$1.23"; "under $0.01" for less than a cent, which "$0.00" would call free.
 */
export const dollars = (usd: number): string =>
  usd > 0 && usd < CENT ? "under $0.01" : `$${usd.toFixed(DECIMALS)}`;

/**
 * Adds up what runs cost. `summary.json`, `diff` and `plan` all count cost with this one function.
 * @param records - Run records.
 * @returns The sum of every reported cost: each run's agent, judge and decision calls, and its failed attempts; null
 *   when none was reported.
 */
export function costOf(records: readonly RunRecord[]): number | null {
  const costs = records.flatMap((record) => [
    knownCost(record),
    record.judge?.costUsd ?? null,
    record.decision?.costUsd ?? null,
    ...(record.attempts ?? []).map((attempt) => attempt.costUsd),
  ]);
  const reported = costs.filter((cost) => cost !== null);
  return reported.length === 0
    ? null
    : reported.reduce((sum, cost) => sum + cost, 0);
}
