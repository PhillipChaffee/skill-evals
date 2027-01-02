import { partitionApplicable } from "../applicability.js";
import type { Case } from "../cases/cases.js";
import type { Results } from "../evaluate.js";
import { fairCase } from "../fair/fair-checks.js";
import { nothingToCompare } from "../fair/fair-cases.js";
import { actorIdentityOf } from "../harnesses/runtime.js";
import type { Harness } from "../harnesses/shared.js";
import { inputHash } from "../input-hash.js";
import type { RunRecord } from "../run/run.js";
import { caseHash } from "../run/run-key.js";
import type { Selection } from "../select.js";
import { selectCases } from "../select.js";

/** Why a run is not re-scored, as the listing words it. */
const CHANGED_BEYOND_CHECKS =
  "not re-scored: the case changed beyond its checks";

/** What `rejudge` does with one stored run. */
type Verdict =
  | { kind: "rescore"; caseDef: Case }
  // The run of a case with nothing to compare, which the new results leave out.
  | { kind: "leave out"; caseDef: Case }
  | { kind: "keep"; note: string | null };

/** What `rejudge` does with every run of the earlier command. */
export interface Plan {
  /** One verdict for each record of the earlier results, in their order. */
  verdicts: Verdict[];
  /** The cases that are re-scored or left out, by id, as the cases directory has them. */
  live: Map<string, Case>;
  /** For each harness id, the live cases as that harness runs them. */
  ran: Record<string, Map<string, Case>>;
  /** The hash of each re-scored case, by harness id and case id. */
  hashes: Record<string, Record<string, string>>;
}

/** What the plan reads besides the earlier results. */
interface Given {
  /** Every case of the cases directory. */
  all: Case[];
  /** The `--case` options and the like. */
  selection: Selection;
  /** The harnesses that the earlier command ran. */
  harnesses: { harness: Harness }[];
}

/**
 * Finds the cases that apply to each harness, in the history mode of the earlier command.
 * @param source - The earlier results.
 * @param given - The cases now and the harnesses.
 * @returns For each harness id, the cases it runs.
 */
const appliedTo = (source: Results, given: Given): Record<string, Case[]> =>
  partitionApplicable(given.harnesses, given.all, {
    historyMode: source.meta.historyMode,
    sandbox: source.meta.sandbox,
  }).ran;

/**
 * Hashes what the agent would see of a case now, as the record's run did.
 * @param record - The stored run, which names the harness and the mode of its history.
 * @param caseDef - The case as it is now.
 * @param model - The model of the earlier command.
 * @returns The `inputHash` of the case now.
 */
const hashNow = (
  record: RunRecord,
  caseDef: Case,
  model: string | null,
): string => {
  const runtime = actorIdentityOf(record.harness);
  return inputHash(caseDef, {
    harness: record.harness,
    ...(runtime !== undefined && { runtime }),
    model: model ?? undefined,
    historyMode: record.historyMode ?? null,
  });
};

/**
 * Decides what to do with each run of an earlier command.
 * @param source - The earlier results.
 * @param given - The cases now, which of them the user selected, and the harnesses.
 * @returns A verdict for each run. A run is kept as it was when its case is not in the cases directory, was not
 *   selected, does not apply to the harness now, changed beyond its checks (its `inputHash` differs from the case's),
 *   or has nothing to compare. The case of a run that is scored again is marked by `fairCase`.
 */
export function planRejudge(source: Results, given: Given): Plan {
  const byId = new Map(given.all.map((one) => [one.id, one]));
  const selected = new Set(
    selectCases(given.all, given.selection).map((one) => one.id),
  );
  const applied = appliedTo(source, given);
  const current = (record: RunRecord): Case | undefined =>
    applied[record.harness]?.find((one) => one.id === record.caseId);
  const changed = new Set<string>();
  const verdicts = source.records.map((record): Verdict => {
    if (!byId.has(record.caseId)) {
      return {
        kind: "keep",
        note: "kept unchanged: the case is not in the cases directory",
      };
    }
    if (!selected.has(record.caseId)) return { kind: "keep", note: null };
    const caseDef = current(record);
    if (caseDef === undefined) {
      return {
        kind: "keep",
        note: `kept unchanged: the case does not apply to ${record.harness} now`,
      };
    }
    if (record.inputHash !== hashNow(record, caseDef, source.model)) {
      changed.add(record.caseId);
      return { kind: "keep", note: CHANGED_BEYOND_CHECKS };
    }
    return nothingToCompare(caseDef, source.subjects) === null
      ? { kind: "rescore", caseDef }
      : { kind: "leave out", caseDef };
  });
  // A case with any run whose question changed keeps all its runs, so that no summary mixes two questions.
  for (const [index, verdict] of verdicts.entries()) {
    const id = source.records[index]?.caseId;
    if (verdict.kind !== "keep" && id !== undefined && changed.has(id)) {
      verdicts[index] = { kind: "keep", note: CHANGED_BEYOND_CHECKS };
    }
  }
  return { ...liveOf(source, verdicts, byId), verdicts };
}

/**
 * Gathers the cases of the runs that are not kept as they were, and marks the case of each run for its subject.
 * @param source - The earlier results.
 * @param verdicts - The verdict of each run; the case of a verdict is replaced by the marked one.
 * @param byId - Every case of the cases directory.
 * @returns The cases by id, the cases that each harness runs, and their hashes.
 */
function liveOf(
  source: Results,
  verdicts: Verdict[],
  byId: Map<string, Case>,
): Omit<Plan, "verdicts"> {
  const live = new Map<string, Case>();
  const ran: Plan["ran"] = {};
  const hashes: Plan["hashes"] = {};
  for (const [index, verdict] of verdicts.entries()) {
    const record = source.records[index];
    if (verdict.kind === "keep" || record === undefined) continue;
    const { caseDef } = verdict;
    live.set(caseDef.id, byId.get(caseDef.id) ?? caseDef);
    (ran[record.harness] ??= new Map()).set(caseDef.id, caseDef);
    (hashes[record.harness] ??= {})[caseDef.id] = caseHash(caseDef);
    verdicts[index] = {
      ...verdict,
      caseDef: fairCase(caseDef, source.subjects, record.subject),
    };
  }
  return { live, ran, hashes };
}
