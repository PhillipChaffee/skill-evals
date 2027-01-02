import type { Evaluation } from "../evaluate.js";
import { describeSubject } from "../subject/subject.js";
import { formatScore } from "../score/score.js";
import {
  discriminationRows,
  discriminationRule,
  PASS_AT,
  footnote,
} from "./delta.js";
import { caseTable, checkTable, suiteTable } from "./html-scores.js";
import { escaped, htmlTable } from "./html-table.js";
import { openedLines, openedNote } from "./opened.js";
import { triggerHeading, triggerTable } from "./trigger.js";

const STYLE = `body{font:14px/1.5 system-ui,sans-serif;margin:2rem auto;max-width:70rem;padding:0 1rem;color:#1b1b1b;background:#fff;overflow-wrap:break-word}
table{border-collapse:collapse;margin:1rem 0;width:100%}
th,td{border:1px solid #bbb;padding:.3rem .6rem;text-align:left;vertical-align:top}
th{background:#eee}
td[data-label="Check"],td[data-label^="Why"]{overflow-wrap:anywhere}
td[data-label="Flake"]{white-space:nowrap}
.below,.invalid{color:#a40000}
.partial,.not-run,.not-applicable{color:#6b5a00}
@media (max-width:45rem){body{margin:1rem auto}thead{display:none}tr{display:block;border:1px solid #bbb;margin:0 0 .8rem;padding:.3rem 0}td{display:block;border:0;padding:.1rem .6rem}td:empty{display:none}td::before{content:attr(data-label) ": ";font-weight:600}}
@media (prefers-color-scheme:dark){body{color:#e6e6e6;background:#161616}th{background:#2a2a2a}td,th,tr{border-color:#555}.below,.invalid{color:#ff8080}.partial,.not-run,.not-applicable{color:#e6c84d}}`;

/**
 * Writes the sections that a comparison adds: the verdicts, the discrimination, and the footnote.
 * @param evaluation - What `evaluate` returned.
 * @returns The HTML of the sections; nothing for one subject.
 */
function comparisonHtml(evaluation: Evaluation): string {
  const note = footnote(evaluation);
  if (note === null) return "";
  const found = discriminationRows(evaluation);
  // Two subjects have one comparison, so the table needs no column to say which subject a row is for.
  const many = evaluation.comparisons.length > 1;
  const discrimination =
    found.length === 0
      ? ""
      : `<h2>Discrimination</h2><p>${escaped(discriminationRule())}</p>${htmlTable(
          [
            "Harness",
            "Case",
            ...(many ? ["Subject arm", "None arm"] : []),
            "None",
            "Subject",
            "Discrimination",
          ],
          found.map((row) => ({
            cells: [
              row.harness,
              row.caseId,
              ...(many ? [row.arm, row.noneArm] : []),
              formatScore(row.none),
              formatScore(row.subject),
              row.label,
            ],
          })),
        )}`;
  return `${discrimination}
<p>${escaped(note)}</p>
`;
}

/**
 * Writes the suite table, the case table and the check table.
 * @param evaluation - What `evaluate` returned.
 * @returns The HTML of the tables, and what the words in them mean.
 */
const tablesHtml = (evaluation: Evaluation): string => `<h2>Suite scores</h2>
${suiteTable(evaluation)}
<h2>Cases</h2>
${caseTable(evaluation)}
<h2>Checks</h2>
${checkTable(evaluation)}
<p>A rep passes a check at a score of ${String(PASS_AT)} or more. Flake is the share of valid reps that disagree with the majority outcome; an even split is 50%.</p>`;

/**
 * Writes the trigger table: for each target skill, recall and the false-trigger rate.
 * @param evaluation - What `evaluate` returned.
 * @returns The HTML of the section; nothing when no case names a target.
 */
function triggerHtml(evaluation: Evaluation): string {
  const found = triggerTable(evaluation);
  if (found === null) return "";
  return `<h2>${escaped(triggerHeading(evaluation))}</h2>
${htmlTable(
  found.head.map((title) => title.charAt(0).toUpperCase() + title.slice(1)),
  found.body.map((cells) => ({ cells })),
)}
`;
}

/**
 * Renders an evaluation as one self-contained HTML page: inline style, tables only, no script and no reference to
 * anything else. Every value is escaped.
 * @param evaluation - What `evaluate` returned.
 * @returns The text of `report.html`.
 */
export function renderHtml(evaluation: Evaluation): string {
  const subjects = evaluation.subjects
    .map(
      (subject) =>
        `<li>${escaped(subject.label)}: ${escaped(describeSubject(subject))}</li>`,
    )
    .join("");
  const bars = evaluation.belowBar
    .map((line) => `<li class="below">${escaped(line)}</li>`)
    .join("");
  const missed =
    bars === "" ? "" : `<h2>Below the pass bar</h2><ul>${bars}</ul>`;
  const stopped =
    evaluation.partial === null
      ? ""
      : `<p class="not-run">The command stopped early: ${escaped(evaluation.partial.reason)}. Scores cover finished runs only.</p>`;
  const opened = openedLines(evaluation)
    .map((line) => `<li>${escaped(line)}</li>`)
    .join("");
  const weaker =
    opened === ""
      ? ""
      : `<h2>Runs without the skill that found one of its name</h2><p>${escaped(openedNote(evaluation))}</p><ul>${opened}</ul>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Skill scores</title><style>${STYLE}</style></head>
<body><main><h1>Skill scores</h1>
<ul>${subjects}</ul>
<p>Exit code ${String(evaluation.exit)}. Output: ${escaped(evaluation.outDir)}</p>${stopped}${missed}${weaker}
${tablesHtml(evaluation)}
${triggerHtml(evaluation)}${comparisonHtml(evaluation)}
</main></body></html>
`;
}
