import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { compared } from "../../testing/delta.js";
import { scoreArgs, scriptedCase } from "../../testing/budget.js";
import { htmlRows } from "../../testing/html.js";
import { plugin } from "../../testing/plant.js";
import { sandbox } from "../../testing/sandbox.js";

const NEVER = { type: "output_contains", text: "zebra" };
const read = (out: string): string =>
  fs.readFileSync(path.join(out, "report.html"), "utf8");

/**
 * Takes the rows of one section of the page.
 * @param html - The page.
 * @param title - The heading of the section.
 * @returns The rows of its table, without the header row.
 */
const section = (html: string, title: string): string[] =>
  htmlRows(html.split(`<h2>${title}</h2>`)[1]?.split("<h2>")[0] ?? "").slice(1);

test("a comparison gives a case one row and one verdict, and says which check failed on which side and why", async () => {
  const box = sandbox();
  const { out } = await compared(box, {
    a: plugin(box, "plugin-good", { answer: "hello zebra" }),
    b: plugin(box, "plugin-bad", { answer: "hello" }),
    checks: [{ type: "output_contains", text: "hello" }, NEVER],
    flags: ["--report", "html"],
  });
  const html = read(out);
  const cases = section(html, "Cases");
  expect(cases).toHaveLength(1);
  // Nothing set a bar, so half of the checks is neither a pass nor a failure.
  expect(cases[0]).toMatch(
    /^cases\/restate \| claude-code \| 1\.00 \| 0\.50 \| hurt \(.*\) \| A: 5 of 5 runs \/ B: 5 of 5 runs \| partial \| $/,
  );
  expect(section(html, "Checks")).toEqual([
    'cases/restate | claude-code | output_contains "hello" | 5/5 | 5/5 | A: 0% / B: 0% | ',
    'cases/restate | claude-code | output_contains "zebra" | 5/5 | 0/5 | A: 0% / B: 0% | B: reps 1-5: no match in the final answer "hello"',
  ]);
});

test("the result of a case says what its score means with and without a bar", async () => {
  const box = sandbox();
  scriptedCase(box, "all");
  scriptedCase(box, "half", { checks: [NEVER] });
  scriptedCase(box, "met", { checks: [NEVER], more: { minScore: 0.5 } });
  scriptedCase(box, "missed", { checks: [NEVER], more: { minScore: 0.9 } });
  const ran = await box.cli(scoreArgs(box, "results", "--report", "html"));
  expect(ran.status, ran.stderr).toBe(1);
  const html = read(path.join(box.root, "results"));
  const results = section(html, "Cases").map((row) => {
    const cells = row.split(" | ");
    return [cells[0], ...cells.slice(4)];
  });
  expect(results).toEqual([
    ["suite/all", "pass", ""],
    ["suite/half", "partial", ""],
    ["suite/met", "bar reached", ""],
    [
      "suite/missed",
      "below its bar",
      "score 0.50 is below the case's minScore 0.90",
    ],
  ]);
  // The missed bar is above the tables, where a reader who was sent a red report looks first.
  expect(html.indexOf("Below the pass bar")).toBeLessThan(
    html.indexOf("Suite scores"),
  );
});

test("a narrow screen has the column's title beside each value, and any word may break", async () => {
  const box = sandbox();
  scriptedCase(box, "broken", { before: [{ fail: "boom" }] });
  await box.cli(scoreArgs(box, "results", "--reps", "3", "--report", "html"));
  const html = read(path.join(box.root, "results"));
  expect(html).toContain("overflow-wrap:anywhere");
  expect(html).toContain("content:attr(data-label)");
  expect(html).toContain('<td data-label="Case">suite/broken</td>');
  // Three reps failed in the same way, which is one reason.
  const [row] = section(html, "Cases");
  expect(row).toContain("| invalid | reps 1-3: ");
  expect(row?.match(/boom/g)).toHaveLength(1);
});
