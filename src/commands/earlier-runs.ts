import fs from "node:fs";
import path from "node:path";
import { stateDir } from "../approval.js";
import type { Results } from "../evaluate.js";
import type { RunMeta } from "../meta.js";
import { RUN_DIR_NAME } from "../output-dir.js";
import type { PlannedSpend } from "../planned-spend.js";
import { readResultsFile } from "../results-file.js";
import { runId } from "../run-id.js";
import type { RunRecord } from "../run/run.js";
import { invalidReason } from "../run/run.js";
import { isObject } from "../scope.js";

// Enough to cover a day's work on a suite, and few enough to read without a pause.
const MOST_DIRS = 20;

/**
 * Keeps the valid records of a list, the last of each run.
 * @param all - Records in the order they were made.
 * @returns The records that count as valid runs. The last record of each run is taken first, so that a valid record
 *   that a later invalid one replaced does not count.
 */
export function validOnes(all: RunRecord[]): RunRecord[] {
  const last = new Map<string, RunRecord>();
  for (const record of all) last.set(runId(record), record);
  return [...last.values()].filter(
    (record) => Array.isArray(record.checks) && invalidReason(record) === null,
  );
}

/**
 * Reads the results of a default run directory.
 * @param dir - The directory.
 * @returns The results; null when the command in it left none that can be read, as a stopped one does, or a file that
 *   is damaged or of another shape. An estimate goes on without them.
 */
function resultsIn(dir: string): Results | null {
  try {
    const { results } = readResultsFile(dir);
    const { caseHashes, models } = results.meta as Partial<RunMeta>;
    return isObject(caseHashes) &&
      Object.values(caseHashes).every(isObject) &&
      isObject(models)
      ? results
      : null;
  } catch {
    return null;
  }
}

/**
 * Finds the earlier runs of the cases that a command is about to run, in the newest default run directories and
 * in the directory that the command continues.
 * @param spend - What the command is about to run.
 * @returns The valid runs of the same case, unchanged since, on the same harness and the same model.
 */
export function earlierRunsOf(spend: PlannedSpend): RunRecord[] {
  const root = path.join(stateDir(), "runs");
  const names = fs.existsSync(root) ? fs.readdirSync(root) : [];
  const newest = names
    .filter((name) => RUN_DIR_NAME.test(name))
    .sort()
    .slice(-MOST_DIRS)
    .map((name) => path.join(root, name));
  const dirs = new Set([...newest, ...(spend.resumed ? [spend.resumed] : [])]);
  return [...dirs].flatMap((dir) => {
    const results = resultsIn(dir);
    if (results === null) return [];
    const { caseHashes, models } = results.meta;
    return validOnes(results.records).filter((record) =>
      spend.cases.some(
        ({ harness, caseId, hash, ownModel }) =>
          record.harness === harness &&
          record.caseId === caseId &&
          caseHashes[harness]?.[caseId] === hash &&
          (ownModel !== null || models.agent === spend.model),
      ),
    );
  });
}
