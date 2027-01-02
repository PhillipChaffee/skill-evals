import fs from "node:fs";
import path from "node:path";
import type { Results } from "../evaluate.js";
import { readResultsFile } from "../results-file.js";
import { runId } from "../run-id.js";
import { UsageError } from "../scope.js";
import { RUNS_FILE, readRuns } from "../store.js";

/** An earlier command's output directory, read for `rejudge`. */
export interface Source {
  dir: string;
  results: Results;
  /** The run key of each run's last line in `results.jsonl`, by `runId`; the judge cache is scoped by it. */
  keys: Map<string, string>;
}

/**
 * Checks that a directory is the output directory of an earlier command.
 * @param dir - The directory.
 * @throws {UsageError} When it holds no `results.jsonl`.
 */
export function requireSource(dir: string): void {
  if (!fs.existsSync(path.join(dir, RUNS_FILE))) {
    throw new UsageError(
      `${dir}: there is no ${RUNS_FILE} in it; rejudge reads the output directory of an earlier run or score`,
    );
  }
}

/**
 * Reads the output directory of an earlier command. It changes nothing.
 * @param dir - The directory.
 * @returns Its results, and the key of each run.
 * @throws {UsageError} When it is not an output directory of this tool.
 */
export function readSource(dir: string): Source {
  requireSource(dir);
  const { results } = readResultsFile(dir);
  const keys = new Map(
    readRuns(dir).lines.map((line) => [runId(line), line.key]),
  );
  return { dir, results, keys };
}
