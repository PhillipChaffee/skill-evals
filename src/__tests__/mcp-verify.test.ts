import fs from "node:fs";
import path from "node:path";
import { expect, onTestFinished, test } from "vitest";
import cursor from "../harnesses/cursor/index.js";
import { cursorServers } from "../harnesses/cursor/mcp.js";
import { runCursor } from "../harnesses/cursor/worker.js";
import { NOT_REPORTED } from "../harnesses/shared.js";
import { loadCatalog } from "../mcp/mocks.js";
import { MCP_CONFIG, readMcpConfig, writeMcpConfig } from "../mcp/stdio.js";
import { startMcp } from "../mcp/stage.js";
import { withMockLog } from "../mcp/verify.js";
import { sandbox } from "../testing/sandbox.js";

test("withMockLog fails closed when complete MCP evidence omits promptTurns", () => {
  const box = sandbox();
  const dir = path.join(box.root, "case");
  box.write("case/tracker/ping.json", {
    description: "ping",
    inputSchema: { type: "object" },
  });
  const catalog = loadCatalog(
    { dir, root: box.root, file: path.join(dir, "case.json") },
    ["./tracker"],
    { "tracker.ping": [{ text: "ok" }] },
  );
  if (!catalog) throw new Error("expected catalog");
  const started = startMcp(cursor, catalog, {
    home: box.root,
    workspace: box.root,
  });
  onTestFinished(() => {
    started.staged.dispose();
  });
  const empty = {
    finalText: "",
    toolCalls: [],
    transcript: [],
    sessionId: null,
    tokens: null,
    costUsd: null,
    loaded: NOT_REPORTED,
    error: null,
  };
  expect(withMockLog(cursor, empty, started).mcpProblems).toEqual([
    expect.stringMatching(/promptTurns/i),
  ]);
  expect(
    withMockLog(cursor, empty, { started, promptTurns: [0] }).mcpProblems,
  ).toEqual([expect.stringMatching(/missing a discovery receipt on turn 0/)]);
});

const LOG = "/tmp/calls.log";

test("readMcpConfig and cursorServers preserve extra env keys, validate type/env, and win DISCOVERY_TURN", () => {
  const box = sandbox();
  writeMcpConfig(
    [
      {
        name: "tracker",
        command: process.execPath,
        args: ["server.mjs"],
        env: { CALLS_LOG: LOG, FOO: "bar", DISCOVERY_TURN: "99" },
      },
    ],
    { dir: box.root, home: box.root, workspace: box.root },
  );
  expect(readMcpConfig(box.root)["tracker"]?.env).toEqual({
    CALLS_LOG: LOG,
    FOO: "bar",
    DISCOVERY_TURN: "99",
  });
  expect(cursorServers(box.root, 3)["tracker"]?.env).toEqual({
    CALLS_LOG: LOG,
    FOO: "bar",
    DISCOVERY_TURN: "3",
  });
  const write = (entry: unknown) => {
    fs.writeFileSync(
      path.join(box.root, MCP_CONFIG),
      JSON.stringify({ mcpServers: { tracker: entry } }),
    );
  };
  write({ type: "http", command: "node", args: [], env: { CALLS_LOG: LOG } });
  expect(() => cursorServers(box.root, 0)).toThrow(/invalid staged Cursor MCP/);
  write({
    type: "stdio",
    command: "node",
    args: [],
    env: { CALLS_LOG: LOG, BAD: 123 },
  });
  expect(() => cursorServers(box.root, 0)).toThrow(/invalid staged Cursor MCP/);
});

test("compact worker request rejects a non-null mcpDir", async () => {
  const frames: unknown[] = [];
  await runCursor(
    {
      v: 1,
      model: "m",
      prompt: "",
      turnIndex: 1,
      maxSteps: null,
      mcpDir: "/tmp/staged-mcp",
      sessionId: "local-1",
      compact: true,
      noTools: false,
      projectRules: false,
    },
    (frame) => frames.push(frame),
    () => Promise.reject(new Error("should not load SDK")),
  );
  expect(frames).toEqual([
    expect.objectContaining({
      type: "end",
      error: "invalid Cursor SDK request",
    }),
  ]);
});
