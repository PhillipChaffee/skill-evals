import fs from "node:fs";
import path from "node:path";
import type { Evaluation } from "../evaluate.js";
import type { Format } from "./formats.js";
import { FORMATS, MARKDOWN_FILE } from "./formats.js";
import { renderHtml } from "./html.js";
import { renderJson } from "./json.js";
import { renderJunit } from "./junit.js";
import { renderReport } from "./markdown.js";
import { redactCase } from "../redact-record.js";
import type { Place } from "./terminal.js";
import { renderTerminal, screenOf } from "./terminal.js";

const RENDERERS: Record<Format, (evaluation: Evaluation) => string> = {
  md: renderReport,
  json: renderJson,
  junit: renderJunit,
  html: renderHtml,
};

/**
 * Takes the login values that the agent was given out of what a report shows.
 * @param evaluation - What `evaluate` returned. Its records are redacted already, as `summarize` makes them.
 * @returns A copy whose cases are redacted too.
 */
const shown = (evaluation: Evaluation): Evaluation => ({
  ...evaluation,
  cases: evaluation.cases.map(redactCase),
  applied: Object.fromEntries(
    Object.entries(evaluation.applied).map(([id, ran]) => [
      id,
      ran.map(redactCase),
    ]),
  ),
});

/**
 * Renders a report without the login values that the agent was given.
 * @param evaluation - What `evaluate` returned.
 * @param format - Which report to make.
 * @returns The text.
 */
export const rendered = (evaluation: Evaluation, format: Format): string =>
  RENDERERS[format](shown(evaluation));

/**
 * Writes the reports a command was asked for.
 * @param evaluation - What `evaluate` returned.
 * @param formats - The formats, from `reportFormats`.
 * @returns The paths of the files written, in the order of `formats`, each also named on standard error as `wrote <path>`.
 *   The markdown report goes to standard output instead, and only when `md` is in the list. On a terminal it goes to
 *   `report.md`, and `printSummary` prints a short form of it.
 */
export function emitReports(
  evaluation: Evaluation,
  formats: Format[],
): string[] {
  const written: string[] = [];
  for (const format of formats) {
    const text = rendered(evaluation, format);
    const file = FORMATS[format];
    if (file === null) {
      if (screenOf(process.stdout) === null) console.log(text);
      else fs.writeFileSync(path.join(evaluation.outDir, MARKDOWN_FILE), text);
      continue;
    }
    const target = path.join(evaluation.outDir, file);
    // A report is made to be shared, so it gets the usual mode.
    fs.writeFileSync(target, text);
    written.push(target);
    console.error(`skill-evals: wrote ${target}`);
  }
  return written;
}

/**
 * Prints the short form of the markdown report, when standard output is a terminal.
 * @param evaluation - What `evaluate` returned.
 * @param formats - The formats, from `reportFormats`. Without `md` nothing is printed.
 * @param place - Where the command ran, and the files it wrote when they are not the usual ones.
 * @returns True when it printed the report.
 */
export function printSummary(
  evaluation: Evaluation,
  formats: Format[],
  place: Pick<Place, "cwd"> & Partial<Place>,
): boolean {
  const screen = screenOf(process.stdout);
  if (screen === null || !formats.includes("md")) return false;
  const text = renderTerminal(shown(evaluation), screen, {
    report: path.join(evaluation.outDir, MARKDOWN_FILE),
    results: evaluation.outDir,
    env: process.env,
    ...place,
  });
  console.log(text);
  return true;
}
