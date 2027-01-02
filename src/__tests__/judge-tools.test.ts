import fs from "node:fs";
import path from "node:path";
import { expect, test, vi } from "vitest";
import * as runtime from "../harnesses/cursor/runtime.js";
import { yesNo } from "../testing/decision-server.js";
import { decisionServer } from "../testing/decision-server.js";
import { reply, judgeServer } from "../testing/judge-server.js";
import { API_KEY } from "../testing/judged.js";
import { fakeBwrap } from "../testing/os-sandbox.js";
import { plantCase } from "../testing/plant.js";
import { readResults, sandbox } from "../testing/sandbox.js";
import { plantSuite } from "../testing/suite.js";

const USAGE_ERROR = 2;
const JUDGE = { type: "judge", rubric: "It says the fix." };
const SCORE_ONE = '{"reason": "ok", "score": 1}';
const PI = "pi";
const CODEX = "codex";
const KEEPS_TOOLS = "the judge harness codex";
const JUDGE_HARNESS = "--judge-harness";

/**
 * Plants a box with one case and the flags that make one harness both the agent and, by default, the judge.
 * @param checks - The checks of the one case.
 * @param id - The harness: pi starts with no tools, and codex cannot. Both run pi's stand-in.
 * @returns The sandbox, the command line, the environment, and the output directory.
 */
function pied(checks: unknown[], id: string = PI) {
  const box = sandbox();
  const cases = plantCase(box, checks);
  box.write("fake/judge/replies.json", [SCORE_ONE]);
  const out = path.join(box.root, "results");
  const args = [
    ...["score", "--subject", "none", "--cases", cases, "--reps", "1"],
    ...["--out", out, "--harness", id],
  ];
  return {
    box,
    args,
    env: { SKILL_EVALS_BIN_PI: box.pi, SKILL_EVALS_BIN_CODEX: box.pi },
    out,
  };
}

test("a judged check whose judge harness keeps its tools is a usage error, before any harness starts", async () => {
  const { box, args, env } = pied([JUDGE], CODEX);
  const ran = await box.cli(args, env);
  expect(ran.status).toBe(USAGE_ERROR);
  expect(ran.stderr).toContain(KEEPS_TOOLS);
  expect(ran.stderr).toContain("--sandbox");
  expect(ran.stderr).toContain("--judge-api");
  expect(fs.existsSync(box.started)).toBe(false);
});

test("a judge harness that --judge-harness names is the one the error names", async () => {
  const box = sandbox();
  const cases = plantCase(box, [JUDGE]);
  const ran = await box.cli(
    [...["score", "--subject", "none", "--cases", cases, "--reps", "1"]].concat(
      [JUDGE_HARNESS, CODEX],
    ),
    { SKILL_EVALS_BIN_CODEX: box.pi },
  );
  expect(ran.status).toBe(USAGE_ERROR);
  expect(ran.stderr).toContain(KEEPS_TOOLS);
  expect(fs.existsSync(box.started)).toBe(false);
});

test("the same suite runs under --sandbox, and the judge is wrapped too", async () => {
  const { box, args, env, out } = pied([JUDGE]);
  const bwrap = fakeBwrap(box);
  const ran = await box.cli([...args, "--sandbox"], env);
  expect(ran.status, ran.stderr).not.toBe(USAGE_ERROR);
  expect(ran.stderr).not.toContain("cannot be started with no tools");
  // The agent, and the judge that pi's fake cannot answer, which the run tries more than once.
  expect(bwrap.starts().length).toBeGreaterThanOrEqual(2);
  expect(readResults(out).records).toHaveLength(1);
});

test("the same suite runs with --judge-api, which starts no judge harness", async () => {
  const { box, args, env, out } = pied([JUDGE]);
  const server = await judgeServer([reply(SCORE_ONE)]);
  const ran = await box.cli(
    [...args, "--judge-api", "anthropic", "--judge-url", server.url],
    { ...env, ANTHROPIC_API_KEY: API_KEY },
  );
  expect(ran.status, ran.stderr).toBe(0);
  expect(server.received).toHaveLength(1);
  expect(readResults(out).records[0]?.checks[0]?.score).toBe(1);
});

test("claude-code as the judge runs: it starts with no tools", async () => {
  const { box, args, env } = pied([JUDGE]);
  const ran = await box.cli([...args, JUDGE_HARNESS, "claude-code"], env);
  expect(ran.status, ran.stderr).not.toBe(USAGE_ERROR);
  const prompts = path.join(box.root, "fake/judge/prompts.jsonl");
  expect(fs.readFileSync(prompts, "utf8")).toContain('"--tools"');
});

test("a Cursor judge needs its own effective model, only for applicable judge checks", async () => {
  const { box, args, env } = pied([JUDGE]);
  // Planning checks installability, but must never start the worker.
  const peer = vi.spyOn(runtime, "cursorRuntime").mockReturnValue({
    url: "file:///unused",
    version: "1.6.0",
  });
  try {
    const plan = (...flags: string[]) =>
      box.cli([...args, JUDGE_HARNESS, "cursor", "--dry-run", ...flags], env);
    box.write("cases/evals/restate/case.json", {
      model: "case-actor-model",
      checks: [JUDGE],
    });
    const missing = await plan();
    expect(missing.status).toBe(USAGE_ERROR);
    expect(missing.stderr).toContain(
      "cases/restate: the Cursor SDK judge needs an explicit model",
    );
    expect(missing.stderr).toContain("--judge-model");
    expect((await plan("--model", "command-model")).status).toBe(0);
    expect((await plan("--judge-model", "command-judge")).status).toBe(0);

    box.write("cases/evals/restate/case.json", {
      checks: [JUDGE],
      requires: ["bin:fixture-command-that-does-not-exist"],
    });
    box.write("cases/evals/plain/prompt.md", "plain task");
    box.write("cases/evals/plain/case.json", {
      checks: [{ type: "output_contains", text: "plain task" }],
    });
    const inapplicable = await plan();
    expect(inapplicable.status, inapplicable.stderr).toBe(0);
    expect(fs.existsSync(box.started)).toBe(false);
  } finally {
    peer.mockRestore();
  }
});

test("a suite with no judged check is unaffected, whatever its harness keeps", async () => {
  const box = sandbox();
  const cases = plantSuite(box, ["alpha", "bravo"]);
  const ran = await box.cli(
    ["score", "--subject", "none", "--cases", cases, "--reps", "1"].concat([
      "--harness",
      PI,
    ]),
    { SKILL_EVALS_BIN_PI: box.pi },
  );
  expect(ran.status, ran.stderr).toBe(0);
});

test("a decision check makes no harness call, so it is not refused", async () => {
  const { box, args, env, out } = pied([
    { type: "decision", question: "Is it plain?", expect: "yes" },
  ]);
  const server = await decisionServer([{ answers: { q1: yesNo(1) } }]);
  const ran = await box.cli(
    [...args, "--decision-model", "decider", "--decision-url", server.url],
    { ...env, BASETEN_API_KEY: "the-decision-key" },
  );
  expect(ran.status, ran.stderr).toBe(0);
  expect(server.received).toHaveLength(1);
  expect(readResults(out).records[0]?.checks[0]?.score).toBe(1);
});

test("a case with a decision check and a judged check is refused for the judged one", async () => {
  const { box, args, env } = pied(
    [{ type: "decision", question: "Is it plain?", expect: "yes" }, JUDGE],
    CODEX,
  );
  const server = await decisionServer([{ answers: { q1: yesNo(1) } }]);
  const ran = await box.cli(
    [...args, "--decision-model", "decider", "--decision-url", server.url],
    { ...env, BASETEN_API_KEY: "the-decision-key" },
  );
  expect(ran.status).toBe(USAGE_ERROR);
  expect(ran.stderr).toContain(KEEPS_TOOLS);
  expect(server.received).toHaveLength(0);
});
