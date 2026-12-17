import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import type { RunRecord } from "../run/run.js";
import { loadCases } from "../cases/cases.js";
import { stageMcp } from "../mcp/stage.js";
import type { McpCall } from "../mcp/types.js";
import type { TranscriptEvent } from "../harnesses/shared.js";
import { configOf, seenBy } from "../testing/mcp.js";
import { script } from "../testing/plant.js";
import { scoreSubject } from "../testing/runs.js";
import { sandbox } from "../testing/sandbox.js";
import type { Sandbox } from "../testing/sandbox.js";

const CONTRACT = {
  description: "Get the status of a pipeline.",
  inputSchema: { type: "object" },
};
const SERVER = "gitlab-user";
const TOOL = "get_pipeline";
const QUALIFIED = `${SERVER}.${TOOL}`;
const FILE = `${SERVER}/${TOOL}.json`;
const POLL = "cases/evals/poll/case.json";
const LOCAL = `cases/evals/poll/mcp/${FILE}`;
const SHARED = `cases/evals/_shared/mcp/${FILE}`;
const CHECKS = [
  { type: "tool_called", kind: "mcp", name: "^gitlab-user\\.get_pipeline$" },
];
const QUEUE = { [QUALIFIED]: [{ text: "running" }, { text: "success" }] };
const CALL = {
  call: {
    name: `mcp__${SERVER}__${TOOL}`,
    input: { project_id: "42", pipeline_id: "9201" },
  },
};
const EXPECTED = [
  { text: "running", isError: false },
  { text: "success", isError: false },
  { text: "no response matches", isError: true },
];

/**
 * Writes a polling case with a local or shared contract reference.
 * @param box - The sandbox.
 * @param ref - The server directory relative to the case.
 */
function poll(box: Sandbox, ref: string): void {
  box.write("cases/evals/poll/one.md", "Start polling the pipeline.\n");
  box.write("cases/evals/poll/two.md", "Check the pipeline again.\n");
  box.write(POLL, {
    mcp: [ref],
    mcpResponses: QUEUE,
    checks: CHECKS,
    turns: [{ prompt: "one.md" }, { prompt: "two.md" }],
  });
  script(box, "poll", {
    match: { prompt: "Start polling" },
    turns: [
      [CALL, { final: "pending" }],
      [CALL, CALL, { final: "done" }],
    ],
  });
}

/**
 * Lists tools over the real staged stdio command.
 * @param cases - The case root.
 * @returns The list reported to the MCP client.
 */
function listed(cases: string): unknown {
  const [one] = loadCases(cases, "poll");
  if (!one?.mcp) throw new Error("polling catalog not loaded");
  const staged = stageMcp(one.mcp);
  try {
    const [server] = staged.servers;
    if (!server) throw new Error("no staged server");
    const child = spawnSync(server.command, server.args, {
      input: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n',
      encoding: "utf8",
      env: server.env,
    });
    expect(child.status, child.stderr).toBe(0);
    return (JSON.parse(child.stdout) as { result: { tools: unknown } }).result
      .tools;
  } finally {
    staged.dispose();
  }
}

/**
 * Reads both the tool results and the public log of the same attempt.
 * @param out - The results directory.
 * @param record - The run to check.
 * @returns The independently captured answers, checked against each other.
 */
function answers(out: string, record: RunRecord) {
  if (!record.transcriptFile) throw new Error("no transcript");
  const file = path.join(out, record.transcriptFile);
  const transcript = JSON.parse(
    fs.readFileSync(file, "utf8"),
  ) as TranscriptEvent[];
  const observed = transcript
    .filter((e) => e.type === "tool_result" && e.kind === "mcp")
    .map((e) => ({ text: e.output, isError: e.isError ?? false }));
  const calls = fs
    .readFileSync(
      file.replace(/\.transcript\.json$/, ".mock-log.jsonl"),
      "utf8",
    )
    .trim()
    .split("\n")
    .map((row) => JSON.parse(row) as McpCall);
  expect(calls.map((call) => call.response)).toEqual(observed);
  expect(calls.every((call) => !("claim" in call) && !("done" in call))).toBe(
    true,
  );
  expect(record.mcpProblems).toBeUndefined();
  return observed;
}

test("local and shared paths produce the same tools and answers, with a separate queue for every attempt", async () => {
  const box = sandbox();
  const cases = path.join(box.root, "cases", "evals");
  const out = path.join(box.root, "results");
  const local = box.write(LOCAL, CONTRACT);
  poll(box, `./mcp/${SERVER}`);
  const localTools = listed(cases);
  expect(localTools).toEqual([{ name: TOOL, ...CONTRACT }]);
  const opts = { subject: "none", cases, reps: 2, out, flags: ["--jobs", "4"] };
  const first = await scoreSubject(box, opts);
  expect(first.status, first.stderr).toBe(0);
  expect(first.records.map((record) => answers(out, record))).toEqual([
    EXPECTED,
    EXPECTED,
  ]);

  const shared = path.join(box.root, SHARED);
  fs.mkdirSync(path.dirname(shared), { recursive: true });
  const definition = fs.readFileSync(local, "utf8");
  fs.renameSync(local, shared);
  poll(box, `../_shared/mcp/${SERVER}`);
  box.write("cases/evals/failure/prompt.md", "Read the failed pipeline.\n");
  box.write("cases/evals/failure/case.json", {
    mcp: [`../_shared/mcp/${SERVER}`],
    mcpResponses: { [QUALIFIED]: [{ text: "failed" }] },
    checks: CHECKS,
  });
  script(box, "failure", {
    match: { prompt: "Read the failed" },
    turns: [[CALL, { final: "failed" }]],
  });
  expect(listed(cases)).toEqual(localTools);
  const sharedOut = path.join(box.root, "shared-results");
  const second = await scoreSubject(box, { ...opts, out: sharedOut });
  expect(second.status, second.stderr).toBe(0);
  expect(
    second.records
      .filter((row) => row.caseId === "cases/poll")
      .map((row) => answers(sharedOut, row)),
  ).toEqual([EXPECTED, EXPECTED]);
  expect(
    second.records
      .filter((row) => row.caseId === "cases/failure")
      .map((row) => answers(sharedOut, row)),
  ).toEqual([
    [{ text: "failed", isError: false }],
    [{ text: "failed", isError: false }],
  ]);
  expect(fs.readFileSync(shared, "utf8")).toBe(definition);
  expect(JSON.stringify(configOf(seenBy(box)))).not.toContain(cases);
});

test("retrying and resuming a run that crashed after its first call each start at the head", async () => {
  const box = sandbox();
  const cases = path.join(box.root, "cases", "evals");
  const out = path.join(box.root, "results");
  box.write(SHARED, CONTRACT);
  poll(box, `../_shared/mcp/${SERVER}`);
  script(box, "poll", {
    match: { prompt: "Start polling" },
    turns: [[CALL, { crash: "stopped after first reply" }]],
  });
  const first = await scoreSubject(box, {
    subject: "none",
    cases,
    out,
    flags: ["--retries", "1"],
  });
  expect(first.status, first.stderr).toBe(3);
  expect(first.records[0]?.attempts).toHaveLength(1);
  expect(first.records.map((row) => answers(out, row))).toEqual([
    [EXPECTED[0]],
  ]);
  poll(box, `../_shared/mcp/${SERVER}`);
  const retried = await scoreSubject(box, {
    subject: "none",
    cases,
    out,
    flags: ["--resume", out],
  });
  expect(retried.status, retried.stderr).toBe(0);
  expect(retried.records.map((row) => answers(out, row))).toEqual([EXPECTED]);
});
