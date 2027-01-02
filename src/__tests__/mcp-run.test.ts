import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { EXIT } from "../exit-codes.js";
import { HARNESSES } from "../harnesses/index.js";
import { startMcp, stageMcp } from "../mcp/stage.js";
import { withMockLog } from "../mcp/verify.js";
import { loadCatalog } from "../mcp/mocks.js";
import { scoreSubject } from "../testing/runs.js";
import { sandbox } from "../testing/sandbox.js";
import { lines, parseText } from "../testing/streams.js";
import {
  GET_ISSUE,
  HIDDEN_ISSUE,
  TOOL,
  inside,
  plantLookup,
} from "../testing/mcp.js";

const NONE = "none";
const SERVER = "tracker";
const PI = "pi";
const CLAUDE = "claude-code";
const TOOL_FILE = "cases/evals/c/mcp/tracker/get.json";
const CONFIG_FILE = "servers.json";
const REPLIES_FILE = "replies.json";
const STREAM_MCP = { capabilities: new Set(["mcp" as const]) };
const UNUSED_REGISTRATION = { id: PI, registerMcp: () => undefined };

test("a call that only the mock log shows makes the run invalid, and the stream is not changed", async () => {
  const box = sandbox();
  const cases = plantLookup(box, [HIDDEN_ISSUE]);
  const ran = await scoreSubject(box, { subject: NONE, cases });
  expect(ran.status).toBe(EXIT.invalid);
  const [record] = ran.records;
  expect(record?.score).toBeNull();
  expect(record?.mcpProblems).toEqual([
    "the mock log and the stream disagree: tracker.get_issue: the stream shows 0, the log 1",
  ]);
  // The stream's own calls are what a check sees: the logged call was not merged in.
  expect(record?.toolCalls).toEqual([]);
});

test("under --isolated the registered mock servers are not unexpected, and any other MCP server still is", async () => {
  const box = sandbox();
  const flags = ["--isolated"];
  const clean = await scoreSubject(box, {
    ...{ subject: NONE, cases: plantLookup(box), flags },
  });
  expect(clean.status, clean.stderr).toBe(0);
  expect(clean.records[0]?.loaded.mcpServers).toEqual([SERVER]);
  expect(clean.records[0]?.unexpected).toEqual([]);

  const other = sandbox();
  const init = { mcp_servers: [{ name: SERVER }, { name: "somebody-elses" }] };
  const cases = plantLookup(other, [GET_ISSUE], { init });
  const breach = await scoreSubject(other, { subject: NONE, cases, flags });
  expect(breach.status).toBe(EXIT.invalid);
  expect(breach.records[0]?.unexpected).toEqual(["MCP server somebody-elses"]);
  expect(breach.records[0]?.score).toBeNull();
});

/**
 * Plants one case with one server.
 * @param text - What the tool replies.
 * @returns The sandbox, the servers, and the run's home and workspace.
 */
function planted(text = "t") {
  const box = sandbox();
  box.write(TOOL_FILE, TOOL);
  const root = path.join(box.root, "cases", "evals");
  const dir = path.join(root, "c");
  const source = loadCatalog(
    { dir, root, file: path.join(dir, "case.json") },
    ["./mcp/tracker"],
    { "tracker.get": [{ text }] },
  );
  if (!source) throw new Error("no test catalog");
  return { box, source, dirs: { home: box.root, workspace: box.root } };
}

test("the staged servers are a copy, and removing them leaves the case alone", () => {
  const { box, source } = planted();
  const staged = stageMcp(source);
  const [server] = staged.servers;
  // The command names a neutral copy of the script, not this package.
  expect(path.basename(server?.args[0] ?? "")).toMatch(/^server\.m(ts|js)$/);
  expect(server?.args[0]).not.toContain("skill-evals");
  expect(path.basename(staged.dir)).toMatch(/^svc-/);
  expect(path.basename(staged.log)).toBe("calls.log");
  expect(Object.keys(server?.env ?? {})).toEqual(["CALLS_LOG"]);
  // The script the agent can read says nothing of what it is for or whose it is.
  const script = fs.readFileSync(server?.args[0] ?? "", "utf8");
  expect(script).not.toMatch(/mock|skill-evals|^#!/im);
  expect(script).not.toContain("//");
  expect(server?.args.slice(1)).toEqual([
    SERVER,
    path.join(staged.dir, "servers/tracker"),
    path.join(staged.dir, REPLIES_FILE),
  ]);
  expect(server?.env).toEqual({ CALLS_LOG: staged.log });
  expect(fs.existsSync(path.join(staged.dir, "servers/tracker/get.json"))).toBe(
    true,
  );
  expect(inside(box.root, staged.dir)).toBe(false);
  staged.dispose();
  expect(fs.existsSync(staged.dir)).toBe(false);
  expect(fs.existsSync(path.join(box.root, TOOL_FILE))).toBe(true);
});

test("a harness that cannot register MCP servers makes the run unable to start, and a registration that throws says why", () => {
  const { source, dirs } = planted();
  const without = startMcp({ id: PI }, source, dirs);
  expect(without.failure).toBe("pi cannot register MCP servers");
  without.staged.dispose();
  const failing = {
    id: PI,
    registerMcp: () => {
      throw new Error("disk full");
    },
  };
  const throwing = startMcp(failing, source, dirs);
  expect(throwing.failure).toBe(
    "could not register the MCP servers for pi: disk full",
  );
  throwing.staged.dispose();
  const claude = HARNESSES.find((harness) => harness.id === CLAUDE);
  if (!claude) throw new Error("no claude-code");
  const registered = startMcp(claude, source, dirs);
  expect(registered.failure).toBeNull();
  const config = path.join(registered.staged.dir, CONFIG_FILE);
  expect(fs.readFileSync(config, "utf8")).toContain('"type": "stdio"');
  registered.staged.dispose();
});

test("a harness without mcp reads the log and changes nothing, and one that shows MCP calls in its stream cross-checks it", () => {
  const { source, dirs } = planted();
  const started = startMcp(UNUSED_REGISTRATION, source, dirs);
  const admission = {
    claim: "ee64ead2-22aa-45b7-8610-400464ef1444",
    server: SERVER,
    tool: "get",
    input: {},
    at: "2026-01-01T00:00:00Z",
  };
  const response = { text: "t", isError: false };
  const { claim, ...publicPart } = admission;
  fs.writeFileSync(
    started.staged.log,
    `${lines(admission, { done: claim, response })}\n`,
  );
  const parsed = parseText(CLAUDE, "");
  const none = { capabilities: new Set<never>() };
  const without = withMockLog(none, parsed, { started });
  expect(without.parsed).toBe(parsed);
  expect(without.mcpProblems).toEqual([]);
  expect(JSON.parse(without.mcpLog ?? "null")).toEqual({
    ...publicPart,
    response,
  });
  // The stream shows MCP calls: the log is a cross-check, and its extra line is a problem.
  const checked = withMockLog(STREAM_MCP, parsed, { started });
  expect(checked.parsed).toBe(parsed);
  expect(checked.mcpProblems).toEqual([
    "the mock log and the stream disagree: tracker.get: the stream shows 0, the log 1",
  ]);
  expect(withMockLog(none, parsed, null)).toEqual({
    parsed,
    mcpLog: null,
    mcpProblems: [],
  });
  started.staged.dispose();
  expect(inside(started.staged.dir, started.staged.dir)).toBe(true);
});

test.each([
  {
    name: "detects a different reply even when call counts and inputs agree",
    scripted: "t",
    observed: "a different answer",
    isError: false,
    problems: [
      "the mock log and the stream disagree: tracker.get: inputs or replies differ",
    ],
  },
  {
    name: "knows the notice Claude Code writes in place of an empty reply",
    scripted: "",
    observed: "(mcp__tracker__get completed with no output)",
    isError: false,
    problems: [],
  },
  {
    name: "does not take that notice for a reply that has text",
    scripted: "t",
    observed: "(mcp__tracker__get completed with no output)",
    isError: false,
    problems: [
      "the mock log and the stream disagree: tracker.get: inputs or replies differ",
    ],
  },
  {
    name: "does not compare reply text Claude Code persisted to disk",
    scripted: "t".repeat(51_000),
    observed:
      "Error: result (51,000 characters across 1 line) exceeds maximum allowed tokens. Output has been saved to /tmp/tool-results/one.txt",
    isError: true,
    problems: [],
  },
  {
    name: "does not compare the preview Claude Code returned in place of a reply",
    scripted: "t".repeat(51_000),
    observed:
      "<persisted-output>\nOutput too large (51KB). Full output saved to: /tmp/tool-results/one.txt\n\nPreview (first 2KB):\nt…\n</persisted-output>",
    isError: false,
    problems: [],
  },
])(
  "the stream cross-check $name",
  ({ scripted, observed, isError, problems }) => {
    const { source, dirs } = planted(scripted);
    const started = startMcp(UNUSED_REGISTRATION, source, dirs);
    try {
      const server = started.staged.servers[0];
      if (!server) throw new Error("no staged server");
      const request = {
        id: 1,
        method: "tools/call",
        params: { name: "get", arguments: {} },
      };
      const child = spawnSync(server.command, server.args, {
        input: `${JSON.stringify(request)}\n`,
        env: server.env,
      });
      expect(child.status, child.stderr.toString()).toBe(0);
      const call = {
        type: "tool_use",
        id: "one",
        name: "mcp__tracker__get",
        input: {},
      };
      const reply = {
        type: "tool_result",
        tool_use_id: "one",
        content: observed,
        is_error: isError,
      };
      const parsed = parseText(
        CLAUDE,
        lines(
          { type: "assistant", message: { content: [call] } },
          { type: "user", message: { content: [reply] } },
        ),
      );
      const result = withMockLog(STREAM_MCP, parsed, { started });
      expect(result.parsed).toBe(parsed);
      expect(result.mcpProblems).toEqual(problems);
    } finally {
      started.staged.dispose();
    }
  },
);

test("a call that a hook stopped needs no journal entry, and any other call without one is a problem", () => {
  const { source, dirs } = planted();
  const started = startMcp(UNUSED_REGISTRATION, source, dirs);
  const use = {
    type: "tool_use",
    id: "one",
    name: "mcp__tracker__get",
    input: {},
  };
  const problemsOf = (content: string, denied: object[]): string[] => {
    const back = { type: "tool_result", tool_use_id: "one", is_error: true };
    const parsed = parseText(
      CLAUDE,
      lines(
        { type: "assistant", message: { content: [use] } },
        { type: "user", message: { content: [{ ...back, content }] } },
        { type: "result", result: "x", permission_denials: denied },
      ),
    );
    return withMockLog(STREAM_MCP, parsed, { started }).mcpProblems;
  };
  try {
    expect(
      problemsOf("PreToolUse:mcp__tracker__get hook error: [x]: no", [
        { tool_name: use.name, tool_use_id: "one" },
      ]),
    ).toEqual([]);
    expect(problemsOf("MCP error -32000: Connection closed", [])).toEqual([
      "the mock log and the stream disagree: tracker.get: the stream shows 1, the log 0",
    ]);
  } finally {
    started.staged.dispose();
  }
});

test("an empty MCP error is empty, and the same words from another tool stay", () => {
  const outputOf = (name: string) =>
    parseText(
      CLAUDE,
      lines(
        {
          type: "assistant",
          message: { content: [{ type: "tool_use", id: "one", name }] },
        },
        {
          type: "user",
          message: {
            content: [
              {
                type: "tool_result",
                tool_use_id: "one",
                content: "Command failed with no output",
                is_error: true,
              },
            ],
          },
        },
      ),
    ).transcript[1]?.output;
  expect(outputOf("mcp__tracker__get")).toBe("");
  expect(outputOf("Bash")).toBe("Command failed with no output");
});

test("a missing journal and an edited reply script each invalidate a run with no calls", () => {
  const { source, dirs } = planted();
  const started = startMcp(UNUSED_REGISTRATION, source, dirs);
  try {
    const parsed = parseText(CLAUDE, "");
    fs.appendFileSync(path.join(started.staged.dir, REPLIES_FILE), "\n");
    expect(withMockLog(STREAM_MCP, parsed, { started }).mcpProblems).toEqual([
      "the mock servers' files were changed during the run",
    ]);
    fs.unlinkSync(started.staged.log);
    expect(
      withMockLog(STREAM_MCP, parsed, { started }).mcpProblems,
    ).toContainEqual(
      expect.stringContaining("could not read the mock journal"),
    );
    fs.mkdirSync(started.staged.log);
    expect(withMockLog(STREAM_MCP, parsed, { started }).mcpProblems).toContain(
      "the mock journal is not a regular file",
    );
  } finally {
    started.staged.dispose();
  }
});
