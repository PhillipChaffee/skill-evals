import fs from "node:fs";
import path from "node:path";
import type { Evaluation } from "../evaluate.js";
import type { Format } from "./formats.js";
import { FORMATS } from "./formats.js";
import { renderHtml } from "./html.js";
import { renderJson } from "./json.js";
import { renderJunit } from "./junit.js";
import { renderReport } from "./markdown.js";
import { redactCase } from "../redact-record.js";

const RENDERERS: Record<Format, (evaluation: Evaluation) => string> = {
  md: renderReport,
  json: renderJson,
  junit: renderJunit,
  html: renderHtml,
};

/**
 * Renders a report without the login values that the agent was given.
 * @param evaluation - What `evaluate` returned. Its records are redacted already, as `summarize` makes them.
 * @param format - Which report to make.
 * @returns The text.
 */
export const rendered = (evaluation: Evaluation, format: Format): string =>
  RENDERERS[format]({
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
 * Writes the reports a command was asked for.
 * @param evaluation - What `evaluate` returned.
 * @param formats - The formats, from `reportFormats`.
 * @returns The paths of the files written, in the order of `formats`, each also named on standard error as `wrote <path>`.
 *   The markdown report is printed to standard output instead, and only when `md` is in the list.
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
      console.log(text);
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
