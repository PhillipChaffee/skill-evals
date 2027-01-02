/* global URL, console, process */

// Checks the numbers that the landing page shows against the recorded runs in
// site/sample/, so that the sample cannot drift from what the tool printed.
// Every line of the terminal block must be a line of first-run.txt, in order.
// Every score and verdict of the sample table must be the one in report.html,
// and the runs and costs must add up from the recorded runs.
//
// Usage: node scripts/check-sample.mjs
import fs from "node:fs";

const site = new URL("../../site/", import.meta.url);
const read = (file) => fs.readFileSync(new URL(file, site), "utf8");

/** @returns {string} What a reader sees of a piece of HTML. */
const textOf = (html) =>
  html
    .replace(/<[^>]*>/g, "")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&")
    .replace(/\s+/g, " ")
    .trim();

/** @returns {string} The part of a page from one text up to the next. */
const between = (html, start, end) => {
  const from = html.indexOf(start);
  return html.slice(from, html.indexOf(end, from));
};

/** @returns {string[][]} The text of each cell of each table row. */
const rowsOf = (html) =>
  [...html.matchAll(/<tr\b.*?<\/tr>/gs)].map(([row]) =>
    [...row.matchAll(/<t[hd]\b.*?<\/t[hd]>/gs)].map(([cell]) => textOf(cell)),
  );

const problems = [];
const expect = (ok, problem) => {
  if (!ok) problems.push(problem);
};

const page = read("index.html");
// The report lines its columns up with spaces, which `textOf` joins.
const recorded = read("sample/first-run.txt")
  .split("\n")
  .map((line) => line.replace(/\s+/g, " ").trim());
const shown = between(page, 'id="demo-output"', "</code>")
  .replace(/^[^>]*>/, "")
  .split("\n")
  .map((line) => textOf(line))
  .filter((line) => line !== "…");
let from = 0;
for (const line of shown) {
  const at = recorded.findIndex(
    (candidate, index) =>
      index >= from && candidate.replace(/^\$ /, "") === line,
  );
  expect(at >= 0, `no run printed this line of the terminal block: ${line}`);
  from = at + 1;
}

const report = rowsOf(read("sample/report.html"));
const sample = rowsOf(between(page, 'id="sample-table"', "</table>")).slice(1);
for (const [name, a, b, verdict] of sample) {
  const row = report.find(([first]) =>
    name.startsWith("suite") ? first === "claude-code" : first === name,
  );
  expect(
    row && [a, b, verdict].every((value) => row.includes(value)),
    `the sample table and report.html differ on ${name}`,
  );
}

const { records } = JSON.parse(read("sample/results.json"));
const spent = records.reduce((total, { costUsd }) => total + costUsd, 0);
const firstRun = /\[(\d+)\/\1\] \$([\d.]+)/.exec(recorded.join("\n"));
const costs = rowsOf(between(page, 'id="cost-table"', "</table>"));
for (const [name, runs, usd] of [
  ["the greeting at the top", firstRun[1], Number(firstRun[2])],
  ["the pipeline skill", String(records.length), spent],
]) {
  const row = costs.find(([first]) => first === name);
  expect(
    row?.[1] === runs && row.includes(`$${usd.toFixed(2)}`),
    `the cost table does not say ${runs} runs for $${usd.toFixed(2)}: ${name}`,
  );
}

console.log(
  `${shown.length} terminal lines and ${sample.length} sample rows checked against site/sample/`,
);
if (problems.length) {
  console.error(problems.join("\n"));
  process.exitCode = 1;
}
