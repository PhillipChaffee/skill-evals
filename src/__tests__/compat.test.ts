import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { evalsOf, plugin, script } from "../testing/plant.js";
import { readResults, sandbox } from "../testing/sandbox.js";

// The 0.0.1-style cases of test/compat/cases, and what they scored on main at 182afab. The literals were captured there, before
// any of the extension work began, and a change to them is a change to what users' existing suites score.
const CASES = path.resolve(import.meta.dirname, "../../test/compat/cases");

/** What a case scored: the run's score, then each check's score in the order of the case file. */
type Expected = [score: number, checks: number[]];

const ALL_ARMS: Record<string, Expected> = {
  "cases/answer-text": [0.7142857142857143, [1, 0, 1, 0, 1]],
  "cases/bare": [0.75, [1, 0, 1, 1]],
};
// With the plugin loaded, which loads the skill `bro` on every run and writes `summary by kit`.
const LOADED: Record<string, Expected> = {
  ...ALL_ARMS,
  "cases/skills-used": [0.5, [1, 0, 0, 1, 1]],
  "cases/tool-use": [0.3333333333333333, [0, 0, 1, 0, 1]],
  "cases/written-files": [0.6666666666666666, [1, 0, 1, 1, 1]],
};
// With no subject, the agent loads nothing and writes `summary by plain`.
const PLAIN: Record<string, Expected> = {
  ...ALL_ARMS,
  "cases/skills-used": [0.3333333333333333, [0, 1, 0, 1, 0]],
  "cases/tool-use": [0.6666666666666666, [0, 0, 1, 1, 1]],
  "cases/written-files": [0.5, [1, 0, 1, 0, 1]],
};
const LOADED_SUITE = 0.5952380952380952;
// A comparison leaves out the checks that no side without the skill can be held to, which 0.0.1 counted: `bro` and the
// calls of the Skill tool in `skills-used` and `tool-use`. The check scores stay, and both sides have the same rest.
const FAIR: Record<string, number> = {
  "cases/skills-used": 1 / 3,
  "cases/tool-use": 2 / 3,
};
const fairly = (each: Record<string, Expected>): Record<string, Expected> =>
  Object.fromEntries(
    Object.entries(each).map(([id, [score, checks]]) => [
      id,
      [FAIR[id] ?? score, checks],
    ]),
  );
const FAIR_LOADED_SUITE = 0.5507936507936508;
const FAIR_PLAIN_SUITE = 0.5063492063492064;

/**
 * Copies the frozen cases into a sandbox, with a plugin whose agent loads the skill `bro`.
 * @returns The sandbox, the evals folder, and the plugin directory.
 */
function planted() {
  const box = sandbox();
  const cases = evalsOf(box);
  fs.cpSync(CASES, cases, { recursive: true });
  return { box, cases, kit: plugin(box, "kit", { skill: "bro" }) };
}

/**
 * Checks every score of one subject against what 0.0.1 gave.
 * @param outDir - Where the command wrote its results.
 * @param given - The subject's label in the results, the run score and check scores for each case, and the suite score.
 * @param given.label - The subject's label.
 * @param given.cases - What each case scored.
 * @param given.suite - What the suite scored.
 */
function expectScores(
  outDir: string,
  given: { label: string; cases: Record<string, Expected>; suite: number },
) {
  const { label, cases: expected, suite } = given;
  const { suites, records } = readResults(outDir);
  const ours = records.filter((record) => record.subject === label);
  expect(ours.map((record) => record.caseId).sort()).toEqual(
    Object.keys(expected),
  );
  for (const record of ours) {
    const [score, checks] = expected[record.caseId] ?? [NaN, []];
    expect(record.ok, record.caseId).toBe(true);
    expect(record.score, record.caseId).toBeCloseTo(score, 12);
    expect(
      record.checks.map((check) => check.score),
      record.caseId,
    ).toEqual(checks);
    const scored = suites[0]?.cases.find((each) => each.id === record.caseId);
    expect(scored?.scores[label], record.caseId).toBeCloseTo(score, 12);
  }
  expect(suites[0]?.suite[label]).toBeCloseTo(suite, 12);
}

test("score gives every frozen case, and the suite, the score 0.0.1 gave", async () => {
  const { box, cases, kit } = planted();
  const outDir = path.join(box.root, "results");
  const result = await box.cli([
    "score",
    "--subject",
    kit,
    "--cases",
    cases,
    "--reps",
    "1",
    "--out",
    outDir,
  ]);
  // `written-files` ends below its minScore; `skills-used` ends exactly on its own, which reaches it.
  expect(result.status, result.stderr).toBe(1);
  expectScores(outDir, {
    label: "subject",
    cases: LOADED,
    suite: LOADED_SUITE,
  });
  expect(readResults(outDir).belowBar).toEqual([
    "claude-code: case `cases/written-files` score 0.67 (1 of 1 runs) does not reach its minScore 0.90",
  ]);
});

test("run gives both subjects of every frozen case, and the suites, the scores 0.0.1 gave, but for the checks that only one side can pass", async () => {
  const { box, cases, kit } = planted();
  const outDir = path.join(box.root, "results");
  const result = await box.cli([
    "run",
    "--a",
    "none",
    "--b",
    kit,
    "--cases",
    cases,
    "--reps",
    "1",
    "--out",
    outDir,
  ]);
  expect(result.status, result.stderr).toBe(1);
  expectScores(outDir, {
    label: "a",
    cases: fairly(PLAIN),
    suite: FAIR_PLAIN_SUITE,
  });
  expectScores(outDir, {
    label: "b",
    cases: fairly(LOADED),
    suite: FAIR_LOADED_SUITE,
  });
});

// Two cases in the 0.0.1 style whose agent asks a question or calls an MCP tool. In 0.0.1 both tools had kind `other`,
// so a matcher of kind `other` with no `name` counted them, and one that named the native MCP name did too.
const KINDS = path.resolve(import.meta.dirname, "../../test/compat/kinds");

test("a matcher of kind other still counts a question call and an mcp call, as 0.0.1 did", async () => {
  const box = sandbox();
  const cases = evalsOf(box);
  fs.cpSync(KINDS, cases, { recursive: true });
  script(box, "question", {
    match: { prompt: "Pick a colour" },
    turns: [
      [
        {
          call: {
            name: "AskUserQuestion",
            input: { questions: [{ question: "Which colour?" }] },
          },
        },
        { final: "blue" },
      ],
    ],
  });
  script(box, "mcp", {
    match: { prompt: "Look up" },
    turns: [
      [
        { call: { name: "mcp__tracker__get_issue", input: { id: 7 } } },
        { final: "issue 7 is open" },
      ],
    ],
  });
  const outDir = path.join(box.root, "results");
  const result = await box.cli([
    ...["score", "--subject", "none", "--cases", cases],
    ...["--reps", "1", "--out", outDir],
  ]);
  expect(result.status, result.stderr).toBe(0);
  const scores = Object.fromEntries(
    readResults(outDir).records.map((record) => [
      record.caseId,
      record.checks.map((check) => check.score),
    ]),
  );
  expect(scores).toEqual({
    "cases/other-question": [1, 0, 1, 1, 0],
    "cases/other-mcp": [1, 0, 1],
  });
});
