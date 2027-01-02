import path from "node:path";
import { expect, test } from "vitest";
import { rootsOf } from "../../cases/case-roots.js";
import type { Evaluation } from "../../evaluate.js";
import { loadSelection } from "../../select.js";
import { LOADS_BRO, NEVER, WRITES_SUMMARY } from "../../testing/delta.js";
import { compared } from "../../testing/delta.js";
import { readResults, sandbox } from "../../testing/sandbox.js";
import { renderTerminal } from "../terminal.js";

const SCREEN = { columns: 60, colors: false };
const PLACE = {
  report: "/else/out/report.md",
  results: "/else/out",
  cwd: "/work",
  env: {},
};
const MISSING = "out/a-folder-with-a-long-name/and-a-long-file-name.txt";

/**
 * Compares two plugins once, and gives what the reports are written from.
 * @returns A way to write the report after a change to what the command made.
 */
async function reported() {
  const box = sandbox();
  const checks = [
    { ...NEVER, path: MISSING },
    NEVER,
    { ...NEVER, path: "out/other.txt" },
    LOADS_BRO,
    { ...NEVER, path: "out/more.txt" },
    WRITES_SUMMARY,
  ];
  const { out } = await compared(box, { checks, reps: 1 });
  const cases = loadSelection(
    rootsOf({ cases: [path.join(box.root, "cases/evals")] }),
    {},
    {},
  );
  return (change: (evaluation: Evaluation) => void = () => undefined) => {
    const evaluation = {
      ...readResults(out),
      exit: 0,
      cases,
      applied: { "claude-code": cases },
      outDir: out,
    } as Evaluation;
    change(evaluation);
    return renderTerminal(evaluation, SCREEN, PLACE);
  };
}

test("a long check is cut, the rest are counted, and a folder outside the working directory has its full path", async () => {
  const text = (await reported())();
  expect(text).toMatch(
    /\n {6}A 0\/1, B 0\/1 {2}file_exists out\/a-folder.*\.\.\.\n/,
  );
  expect(text).toContain(
    "\n      and 2 more checks that did not always pass\n",
  );
  expect(text).not.toContain("summary.txt");
  expect(text).toMatch(
    /\nFull report: \/else\/out\/report\.md\nSee why: .* \/else\/out /,
  );
});

test("a case name that is too long for the line has one of its own", async () => {
  const long = `cases/${"restate-".repeat(6)}`;
  const text = (await reported())((evaluation) => {
    for (const { cases } of evaluation.suites)
      for (const one of cases) one.id = long;
    for (const one of evaluation.cases) one.id = long;
  });
  expect(text).toMatch(new RegExp(`\\n {2}${long}\\n {12,}`));
});

test("the top says who judged and what it cost, and invalid runs are counted by their reason", async () => {
  const text = (await reported())((evaluation) => {
    const [first, second] = evaluation.records;
    if (!first || !second) return;
    evaluation.cases[0]?.checks.push({
      type: "judge",
      weight: 1,
      rubric: "Polite?",
    });
    evaluation.judge = "claude-code, model opus";
    first.costUsd = 0.004;
    evaluation.records = ["one", "two", "three", "two", "four", "five"].map(
      (error, at) => ({ ...first, rep: at + 1, ok: false, score: null, error }),
    );
    evaluation.partial = { reason: "budget" };
    evaluation.notRun = [
      { harness: "claude-code", caseId: first.caseId, subject: "b", rep: 2 },
    ];
  });
  expect(text).toMatch(/judge: claude-code, model opus,\s+6 runs, \$0\.02/);
  expect(text).toMatch(
    /Invalid runs, which do not count: 6 of 6\.\n {2}2x run failed: two\n/,
  );
  expect(text).toContain("  and 2 more reasons, in the full report");
  expect(text).toMatch(/stopped early: 1 run did not run/);
  expect(text).toMatch(/Also in the full report: .*Stopped early/);
});

test("nothing ran: the report says where the full one is, and names no run", async () => {
  const text = (await reported())((evaluation) => {
    evaluation.records = [];
    evaluation.suites = evaluation.suites.map((suite) => ({
      ...suite,
      applicable: 0,
    }));
  });
  expect(text).toContain("claude-code: no case applies to it");
  expect(text.split("\n").at(-1)).toBe("Full report: /else/out/report.md");
});

test("with two subjects the scores that compare harnesses are named by subject", async () => {
  const text = (await reported())((evaluation) => {
    evaluation.commonSet = {
      cases: ["cases/restate", "cases/other"],
      suite: { "claude-code": { a: 0.5, b: 1 }, pi: { a: null, b: 0 } },
      runs: {},
    };
  });
  expect(text).toMatch(/use only the 2 cases that ran on all\s+of them:/);
  expect(text).toContain(
    "\n  claude-code: A 0.50, B 1.00\n  pi: A n/a, B 0.00",
  );
});

test("the advice names only what would help, and the next step names the rep that failed", async () => {
  const text = (await reported())((evaluation) => {
    const [first] = evaluation.records;
    if (!first) return;
    evaluation.reps = 20;
    evaluation.records = [{ ...first, rep: 3 }];
    evaluation.partial = { reason: "duration" };
    for (const caseDef of evaluation.cases) caseDef.checks.splice(0, 2);
    for (const { harnesses } of evaluation.comparisons)
      for (const { suite } of harnesses) suite.verdict = "within noise";
  });
  expect(text).toContain(", 1 run\n");
  expect(text).toContain("0 runs did not run");
  expect(text).toContain("\n      and 1 more check that did not always pass\n");
  expect(text).toMatch(
    /"within noise": these runs show no clear difference\.\n/,
  );
  expect(text).toMatch(/needs 5 valid runs on each side\.\n/);
  expect(text).toMatch(/ cases\/restate --rep 3$/);
});

test("the next step is a run of the case that got worse, and a check that was not asked counts against none", async () => {
  const text = (await reported())((evaluation) => {
    const [first] = evaluation.records;
    if (!first) return;
    const run = { ...first, subject: "b" };
    evaluation.records = [
      { ...run, rep: 1, score: 1 },
      { ...run, rep: 2, score: null, ok: false, error: "gone" },
      {
        ...run,
        rep: 3,
        score: 1,
        checks: first.checks.map((check) => ({ ...check, score: null })),
      },
    ];
    for (const { harnesses } of evaluation.comparisons)
      for (const { cases } of harnesses)
        for (const one of cases) one.verdict = "hurt";
  });
  expect(text).toMatch(/\nSee why: .* cases\/restate --rep 2$/);
  const asked = (await reported())((evaluation) => {
    const [first] = evaluation.records;
    if (!first) return;
    const checks = first.checks.map((check) => ({
      ...check,
      score: null,
      notScored: true as const,
    }));
    evaluation.records = [{ ...first, subject: "b", score: 1, checks }];
  });
  expect(asked).not.toContain("file_exists");
  expect(asked).toMatch(/\nSee what the agent did: .*$/);
});
