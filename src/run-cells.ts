/** One harness, one case and one subject label: the runs behind one case score. */
interface Cell {
  harness: string;
  caseId: string;
  subject: string;
}

/** Gives the runs of one harness, case and subject label, in the order of the records they were grouped from. */
export type RunsOf<T> = (cell: Cell) => readonly T[];

/**
 * Groups runs by harness, case and subject label, once, so that reading the runs of a case costs no scan of them all.
 * @param records - Run records.
 * @returns The runs of a cell, in the order of `records`; none for a cell with no run.
 */
export function runsByCell<T extends Cell>(records: readonly T[]): RunsOf<T> {
  // Nested maps, not one joined key, so that no id can collide with another however it is spelled.
  const byHarness = new Map<string, Map<string, Map<string, T[]>>>();
  for (const record of records) {
    const byCase =
      byHarness.get(record.harness) ?? new Map<string, Map<string, T[]>>();
    const bySubject = byCase.get(record.caseId) ?? new Map<string, T[]>();
    const runs = bySubject.get(record.subject) ?? [];
    runs.push(record);
    bySubject.set(record.subject, runs);
    byCase.set(record.caseId, bySubject);
    byHarness.set(record.harness, byCase);
  }
  return ({ harness, caseId, subject }) =>
    byHarness.get(harness)?.get(caseId)?.get(subject) ?? [];
}
