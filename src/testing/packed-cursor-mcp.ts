import type { SpawnSyncReturns } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { expect } from "vitest";
import { EXIT } from "../exit-codes.js";
import { readResults } from "./sandbox.js";

type Run = (command: string, ...args: string[]) => SpawnSyncReturns<string>;
type Score = ReturnType<typeof scorer>;
const CASES = "skills/cursor-mcp/evals";
const LONG_LENGTH = 45000;
const LONG = `START_${"X".repeat(LONG_LENGTH)}_END`;
type MockFixture = {
  prompt: string;
  server: string;
  tool: string;
  text: string;
  judge?: boolean;
};

/**
 * Scores one case through the packed runner.
 * @param project - The packed install root.
 * @param run - The launcher with an offline Cursor peer and a fake Claude judge.
 * @returns A command that checks the exit code and reads its record.
 */
function scorer(project: string, run: Run) {
  const bin = path.join(project, "node_modules/.bin/skill-evals");
  return (cases: string, only: string, expected: number) => {
    const out = only.replace("/", "-") + "-results";
    const result = run(
      bin,
      "score",
      "--subject",
      "none",
      "--harness",
      "cursor",
      "--model",
      "fixture-model",
      "--reps",
      "1",
      "--yes",
      "--cases",
      cases,
      "--case",
      only,
      "--out",
      out,
      "--judge-harness",
      "claude-code",
      "--judge-model",
      "sonnet",
    );
    expect(result.status, result.stderr || result.stdout).toBe(expected);
    const [record] = readResults(path.join(project, out)).records;
    if (!record) throw new Error(result.stderr || result.stdout);
    return record;
  };
}

/**
 * Writes a local mock case beside the installed fixture.
 * @param project - The packed install root.
 * @param name - The local case name.
 * @param fixture - Its script, server, tool and one reply.
 */
function plant(project: string, name: string, fixture: MockFixture): void {
  const { prompt, server, tool, text, judge } = fixture;
  const dir = path.join(project, CASES, name);
  const contracts = path.join(dir, "mcp", server);
  fs.mkdirSync(contracts, { recursive: true });
  fs.writeFileSync(
    path.join(contracts, `${tool}.json`),
    JSON.stringify({ description: "Test tool", inputSchema: {} }),
  );
  fs.writeFileSync(path.join(dir, "prompt.md"), prompt);
  fs.writeFileSync(
    path.join(dir, "case.json"),
    JSON.stringify({
      mcp: [`./mcp/${server}`],
      mcpResponses: { [`${server}.${tool}`]: [{ text }] },
      checks: [
        { type: "output_contains", text: "pong" },
        ...(judge ? [{ type: "judge", rubric: "The answer is pong." }] : []),
      ],
    }),
  );
}

/**
 * Compares two no-call runs that differ only in whether the mock was discovered.
 * @param project - The packed install root.
 * @param score - The packed score launcher.
 */
function expectDiscovery(project: string, score: Score): void {
  const tracker = { server: "tracker", tool: "get_issue", text: "unused" };
  plant(project, "idle", { ...tracker, prompt: "mcp:idle" });
  plant(project, "broken", {
    ...tracker,
    prompt: "mcp:idle:broken",
    judge: true,
  });
  const idle = score(CASES, "cursor-mcp/idle", 0);
  expect(idle.score).toBe(1);
  expect(idle.toolCalls).toEqual([]);
  expect(idle.mcpProblems).toBeUndefined();
  const broken = score(CASES, "cursor-mcp/broken", EXIT.invalid);
  expect(broken.finalText).toBe(idle.finalText);
  expect(broken).toMatchObject({
    score: null,
    judge: null,
    judgeProblem: null,
  });
  expect(broken.mcpProblems?.join(" ")).toMatch(/tracker.*discovery/);
}

/**
 * Distinguishes observed empty replies, absent text and unequal evidence.
 * @param project - The packed install root.
 * @param score - The packed score launcher.
 */
function expectReplies(project: string, score: Score): void {
  const river = { server: "river-desk", tool: "lookup" };
  for (const kind of ["empty", "missing", "truncated", "input"]) {
    plant(project, kind, {
      ...river,
      prompt: `mcp:single:${kind}`,
      text: LONG,
    });
    const record = score(CASES, `cursor-mcp/${kind}`, EXIT.invalid);
    expect(record.score, kind).toBeNull();
    expect(record.mcpProblems?.join(" ")).toMatch(/river-desk\.lookup/);
  }
  plant(project, "observed-empty", {
    ...river,
    prompt: "mcp:single",
    text: "",
  });
  const empty = score(CASES, "cursor-mcp/observed-empty", 0);
  expect(empty.score).toBe(1);
  expect(empty.mcpProblems).toBeUndefined();
}

/**
 * Runs installed Cursor MCP cases over the real packaged stdio server.
 * @param project - The packed install root.
 * @param run - The launcher with an offline Cursor peer and a fake Claude judge.
 */
export function expectPackedMcp(project: string, run: Run): void {
  const score = scorer(project, run);
  const demo = "node_modules/skill-evals/examples/skills/demo/evals";
  const lookup = score(demo, "demo/mcp-mocks", 0);
  expect(lookup.checks.map((check) => check.score)).toEqual([1, 1, 1]);
  expect(lookup.toolCalls).toMatchObject([
    { kind: "mcp", name: "tracker.get_issue", input: { id: "SHOP-7" } },
  ]);
  expect(lookup.mcpProblems).toBeUndefined();
  fs.mkdirSync(path.join(project, CASES), { recursive: true });
  fs.writeFileSync(
    path.join(project, "skills/cursor-mcp/SKILL.md"),
    "Use the mock tool.",
  );
  expectDiscovery(project, score);
  expectReplies(project, score);
}
