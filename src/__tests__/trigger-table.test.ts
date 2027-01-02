import path from "node:path";
import { expect, test } from "vitest";
import { requireApproved } from "../approval.js";
import { loadCases } from "../cases/cases.js";
import { rootsOf } from "../cases/case-roots.js";
import { exclusionsOf } from "../exclusions.js";
import { triggerTable } from "../report/trigger.js";
import { sandbox } from "../testing/sandbox.js";
import { loads, plantRoot } from "../testing/roots.js";
import { caseOf, evaluationOf, runOf } from "../testing/trigger-eval.js";

const ONE_EVALS = "/a/one/evals";

const HARNESS = "h";
const ONE_RUN = "1.00 (1 run)";
const NO_RUNS = "n/a (0 runs)";

test("a check without a skill counts for the targets of its case, and an invalid run counts for nothing", () => {
  const cases = [
    caseOf("t", { kind: "trigger", targets: ["a", "b"] }),
    caseOf("n", { kind: "negative", targets: ["a"] }),
  ];
  const table = triggerTable(
    evaluationOf([HARNESS], cases, [
      runOf({ caseId: "t", harness: HARNESS }, [
        { type: "skill_loaded", score: 1 },
      ]),
      runOf(
        { caseId: "t", harness: HARNESS },
        [{ type: "skill_loaded", score: 0 }],
        "crashed",
      ),
      runOf({ caseId: "n", harness: HARNESS }, [
        { type: "skill_not_loaded", score: 0 },
      ]),
      runOf({ caseId: "n", harness: HARNESS }, [
        { type: "skill_not_loaded", score: null },
      ]),
    ]),
  );
  expect(table?.head).toEqual([
    "skill",
    "trigger recall",
    "false-trigger rate",
  ]);
  expect(table?.body).toEqual([
    ["a", ONE_RUN, ONE_RUN],
    ["b", ONE_RUN, NO_RUNS],
  ]);
});

test("with more than one harness the table has a row for each, and a case with no targets gives no table", () => {
  const cases = [caseOf("t", { kind: "trigger", targets: ["a"] })];
  const records = [
    runOf({ caseId: "t", harness: "h1" }, [
      { type: "skill_loaded", skill: "a", score: 1 },
    ]),
    runOf({ caseId: "t", harness: "h2" }, [
      { type: "skill_loaded", skill: "a", score: 0.5 },
    ]),
  ];
  const table = triggerTable(evaluationOf(["h1", "h2"], cases, records));
  expect(table?.head[0]).toBe("harness");
  expect(table?.body.map(([harness, , recall]) => [harness, recall])).toEqual([
    ["h1", ONE_RUN],
    ["h2", "0.50 (1 run)"],
  ]);
  expect(
    triggerTable(evaluationOf([HARNESS], [caseOf("t", {})], [])),
  ).toBeNull();
});

test("every root, a single one too, is named by its skill folder", () => {
  expect(rootsOf({ cases: [ONE_EVALS] })).toEqual([
    { dir: ONE_EVALS, prefix: "one" },
  ]);
  expect(rootsOf({ cases: [ONE_EVALS, "/b/two/evals"] })).toEqual([
    { dir: ONE_EVALS, prefix: "one" },
    { dir: "/b/two/evals", prefix: "two" },
  ]);
  expect(exclusionsOf({ cases: ["/a/one"] }, "/").cases).toEqual(["/a/one"]);
});

test("the approval prompt names every root", async () => {
  const box = sandbox();
  const greet = plantRoot(box, "greet", { a: { checks: loads("bro") } });
  const write = plantRoot(box, "write", { b: { checks: loads("bro") } });
  const env = { SKILL_EVALS_STATE_DIR: path.join(box.root, "state") };
  const terminal = { interactive: false, ask: () => Promise.resolve("") };
  const refused = requireApproved(
    {
      casesDirs: [greet, write],
      cases: [greet, write].flatMap((dir) => loadCases(dir)),
    },
    { terminal, env },
  );
  await expect(refused).rejects.toThrow(
    `skill-evals list --cases ${greet} --cases ${write} --show-prompts`,
  );
  await expect(refused).rejects.toThrow(
    `${greet}, ${write} has not been approved`,
  );
});
