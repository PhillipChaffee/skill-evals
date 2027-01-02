import fs from "node:fs";
import path from "node:path";
import { weightedMean } from "../score/score.js";

/** What of a stored run a version from before the rule wrote otherwise. */
interface Stored {
  score?: number | null;
  checks?: { score: number | null; weight: number; notCounted?: string }[];
}

/**
 * Takes the marks off every stored run, and scores it on all of its checks.
 * @param value - A parsed line of `results.jsonl`, or the parsed `results.json`; changed in place.
 */
function unmark(value: unknown): void {
  const { record, records } = value as { record?: Stored; records?: Stored[] };
  for (const each of records ?? [record ?? (value as Stored)]) {
    if (each.checks === undefined) continue;
    for (const check of each.checks) delete check.notCounted;
    each.score = weightedMean(each.checks);
  }
}

/**
 * Makes an output directory what a version wrote that counted every check in a comparison.
 * @param out - The directory of a finished command.
 */
export function olden(out: string): void {
  const whole = path.join(out, "results.json");
  const results = JSON.parse(fs.readFileSync(whole, "utf8")) as unknown;
  unmark(results);
  fs.writeFileSync(whole, JSON.stringify(results));
  const each = path.join(out, "results.jsonl");
  const lines = fs
    .readFileSync(each, "utf8")
    .split("\n")
    .map((line) => {
      if (line === "") return line;
      const parsed = JSON.parse(line) as unknown;
      unmark(parsed);
      return JSON.stringify(parsed);
    });
  fs.writeFileSync(each, lines.join("\n"));
}
