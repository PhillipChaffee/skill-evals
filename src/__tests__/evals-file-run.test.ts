import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { scanCase } from "../blinding/blinding-case.js";
import { loadCases } from "../cases/cases.js";
import { ASSERTIONS, CSV, SALES, plantEvals } from "../testing/evals-file.js";
import { API_KEY, FAIL, PASS, REPLIES_FILE } from "../testing/judged.js";
import { judgeServer } from "../testing/judge-server.js";
import { plugin, script } from "../testing/plant.js";
import { KEEP, REJUDGED, onlyRecord } from "../testing/rejudge.js";
import {
  installInPlaceOfClaude,
  ruledSubject,
  workspaceRules,
} from "../testing/rules.js";
import { readResults, sandbox } from "../testing/sandbox.js";

const GRADED = { ...SALES, assertions: ASSERTIONS };
const PROMPTS = "fake/judge/prompts.jsonl";
const IMAGE_WARNING = "cannot open images";
const PNG = "chart.png";
const REPORT = "jan is the top month";

/**
 * Plants an `evals.json` and an agent that writes a report, a chart and a by-product.
 * @param entries - The `evals` list.
 * @returns The sandbox, and a function that scores the cases.
 */
function planted(entries: unknown[] = [GRADED]) {
  const box = sandbox();
  const cases = plantEvals(box, entries);
  const subject = plugin(box, "plugin-owned", {});
  const write = (file: string, content: string) => ({
    call: { name: "Write", input: {}, write: { path: file, content } },
  });
  script(box, "agent", {
    turns: [
      [
        write("report.md", REPORT),
        write(PNG, "png bytes"),
        write("node_modules/dep/index.js", "BYPRODUCT"),
        { final: "I made the chart." },
      ],
    ],
  });
  box.write(REPLIES_FILE, [PASS, FAIL]);
  const out = path.join(box.root, "results");
  const score = (flags: string[] = [], env: Record<string, string> = {}) =>
    box.cli(
      [
        ...["score", "--subject", subject, "--cases", cases],
        ...["--reps", "1", "--out", out, ...flags],
      ],
      env,
    );
  return { box, cases, out, score };
}

test("score runs an evals.json as it is, and its score is the share of assertions that passed", async () => {
  const { box, out, score } = planted();
  const ran = await score();
  expect(ran.status, ran.stderr).toBe(0);
  const record = onlyRecord(out);
  expect(record.checks.map((check) => check.score)).toEqual([1, 0]);
  expect(record.score).toBe(0.5);
  const logged = fs.readFileSync(path.join(box.root, PROMPTS), "utf8");
  const [first] = logged.trim().split("\n");
  const { prompt } = JSON.parse(first ?? "") as { prompt: string };
  expect(prompt).toContain(SALES.prompt);
  expect(prompt).toContain(ASSERTIONS[0]);
  expect(prompt).toContain("I made the chart.");
  expect(prompt).toContain("Input files: data/sales_2025.csv\n");
  expect(prompt).toContain(CSV);
  expect(prompt).toContain(REPORT);
  expect(prompt).toMatch(/Created by the run: .*report\.md/);
  expect(prompt).not.toContain("BYPRODUCT");
  expect(ran.stderr.split(IMAGE_WARNING)).toHaveLength(2);
});

test("over the API the judge gets the chart that the run made, and no warning about images", async () => {
  const { score } = planted();
  const reply = { text: PASS };
  const server = await judgeServer([reply, reply]);
  const ran = await score(
    ["--judge-api", "anthropic", "--judge-url", server.url],
    { ANTHROPIC_API_KEY: API_KEY },
  );
  expect(ran.status, ran.stderr).toBe(0);
  const sent = JSON.stringify(server.received[0]);
  expect(sent).toContain(Buffer.from("png bytes").toString("base64"));
  expect(sent).toContain("attached as an image");
  expect(ran.stderr).not.toContain(IMAGE_WARNING);
});

test.each([
  ["with the archive scores a new assertion", [KEEP], 1],
  ["without the archive leaves a new assertion unscored", [], null],
])("rejudge %s", async (_name, flags, expected) => {
  const { box, cases, out, score } = planted();
  await score(flags);
  plantEvals(box, [{ ...SALES, assertions: ["It names january"] }]);
  box.write(REPLIES_FILE, [PASS, PASS, PASS]);
  const ran = await box.cli(["rejudge", out, "--cases", cases]);
  expect(ran.status, ran.stderr).toBe(expected === null ? 3 : 0);
  expect(onlyRecord(out, REJUDGED).checks[0]?.score).toBe(expected);
  const asked = fs
    .readFileSync(path.join(box.root, PROMPTS), "utf8")
    .split("\n")
    .filter((line) => line.includes("It names january"));
  expect(asked).toHaveLength(expected === null ? 0 : 1);
  for (const line of asked) expect(line).toContain(REPORT);
});

test("entries and case folders of one skill run together", async () => {
  const { box, cases, out, score } = planted();
  box.write("csv/evals/extra/prompt.md", "Say done.\n");
  box.write("csv/evals/extra/case.json", {
    checks: [{ type: "output_contains", text: "chart" }],
  });
  const ran = await score();
  expect(ran.status, ran.stderr).toBe(0);
  const ids = readResults(out).records.map((record) => record.caseId);
  expect(ids.sort()).toEqual(["csv/1", "csv/extra"]);
  expect(loadCases(cases, "extra")[0]?.evalsFile).toBeUndefined();
});

test("list, validate and explain read an entry", async () => {
  const { box, cases } = planted();
  const listed = await box.cli(["list", "--cases", cases]);
  expect(listed.stdout).toContain("csv/1: 2 checks");
  const valid = await box.cli(["validate", "--cases", cases]);
  expect(valid.stdout).toContain("1 cases, 0 problems, 0 warnings");
  const explained = await box.cli(["explain", "csv/1", "--cases", cases]);
  expect(explained.status, explained.stderr).toBe(0);
  expect(explained.stdout).toContain('"evals": "evals.json"');
  expect(explained.stdout).toContain('"path": "files/sales_2025.csv"');
  expect(explained.stdout).toContain('"to": "data/sales_2025.csv"');
});

test("explain shows an entry that has no input files", async () => {
  const { box, cases } = planted([{ ...GRADED, files: [] }]);
  const explained = await box.cli(["explain", "csv/1", "--cases", cases]);
  expect(explained.stdout).toContain('"evals": "evals.json"');
  expect(explained.stdout).not.toContain('"inputs"');
});

test("init refuses an id that an entry has", async () => {
  const { box, cases } = planted([{ ...GRADED, id: "one" }]);
  const flags = ["--kind", "outcome", "--cases", cases];
  const refused = await box.cli(["init", "one", ...flags]);
  expect(refused.status).toBe(2);
  expect(refused.stderr).toMatch(/evals\.json already has an entry.*"one"/);
  const made = await box.cli(["init", "two", ...flags]);
  expect(made.status, made.stderr).toBe(0);
});

test("an input file that would land on a rule is a load error", async () => {
  const { box, cases } = planted([
    {
      ...GRADED,
      prompt: "Read .agent-rules/no-sleep.md.",
      files: ["files/no-sleep.md"],
    },
  ]);
  box.write("csv/evals/files/no-sleep.md", "mine\n");
  installInPlaceOfClaude(workspaceRules);
  const subject = ruledSubject(box, { "no-sleep.md": "Never sleep." });
  const ran = await box.cli([
    ...["validate", "--cases", cases, "--subject", subject],
  ]);
  expect(ran.stdout).toMatch(/clashes with the rule no-sleep\.md/);
});

test("the path of an input file is scanned for words that unblind the agent", () => {
  const box = sandbox();
  const evals = plantEvals(box, [
    { ...GRADED, files: ["files/benchmark/a.csv"] },
  ]);
  box.write("csv/evals/files/benchmark/a.csv", CSV);
  const [one] = loadCases(evals);
  if (!one) throw new Error("no case");
  const found = scanCase(one, ["benchmark"]).map((lint) => lint.text);
  expect(found).toEqual([
    expect.stringContaining('the prompt holds "benchmark"'),
    expect.stringContaining('workspace/ holds "benchmark" in 1 path'),
  ]);
});
