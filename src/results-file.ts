import fs from "node:fs";
import path from "node:path";
import type { Results } from "./evaluate.js";
import { UsageError, isObject, messageOf } from "./scope.js";
import { isRecord } from "./store-shape.js";
import { readJson } from "./json-file.js";

/** The file that a command writes its results to. */
const RESULTS_FILE = "results.json";

/**
 * Tells whether a parsed file holds the results of a command.
 * @param value - What `JSON.parse` returned.
 * @returns True when it has schema version 1, and lists of subjects, suites and whole run records.
 */
const isResults = (value: unknown): boolean =>
  isObject(value) &&
  value["schemaVersion"] === 1 &&
  isObject(value["meta"]) &&
  Array.isArray(value["subjects"]) &&
  value["subjects"].every(isObject) &&
  Array.isArray(value["suites"]) &&
  Array.isArray(value["records"]) &&
  value["records"].every(isRecord);

/**
 * Reads the results of a command.
 * @param where - An output directory, or the path of a `results.json`.
 * @returns The parsed results and the directory that holds them.
 * @throws {UsageError} When there is no such file, it is not JSON, or it is not results of this tool: `schemaVersion` 1
 *   with `meta` and the lists that every command reads.
 */
export function readResultsFile(where: string): {
  results: Results;
  dir: string;
  file: string;
} {
  const given = path.resolve(where);
  const file =
    fs.existsSync(given) && fs.statSync(given).isDirectory()
      ? path.join(given, RESULTS_FILE)
      : given;
  let parsed: unknown;
  try {
    parsed = readJson(file);
  } catch (error) {
    throw new UsageError(
      `${file}: cannot read the results: ${messageOf(error)}`,
    );
  }
  if (!isResults(parsed)) {
    throw new UsageError(
      `${file}: not the results of skill-evals, or not all of them: expected schemaVersion 1, meta, a list of subjects, a list of suites and whole run records`,
    );
  }
  return {
    results: parsed as Results,
    dir: path.dirname(file),
    file,
  };
}
