import { expect, test } from "vitest";
import claudeCode from "../harnesses/claude-code/index.js";
import cursor from "../harnesses/cursor/index.js";
import { captureCursor } from "../harnesses/cursor/capture.js";
import { parseCursor } from "../harnesses/cursor/stream.js";
import type { CursorFrame } from "../harnesses/cursor/stream.js";
import { withMockLog } from "../mcp/verify.js";
import { endOf } from "../session/session-end.js";
import { cursorEnd, lines } from "../testing/streams.js";
import { lifecyclePart, resultsByCall } from "../transcript.js";

const read = (path: string) => ({ type: "read", args: { path } });
const BAD = "invalid or incomplete Cursor SDK evidence";
const step = { v: 1, type: "step", step: 1 };
const frame = (event: object) => ({ v: 1, type: "event", event });
const claim = {
  role: "assistant",
  type: "tool_call",
  name: "read",
  kind: "read",
  input: { path: "/left" },
  turn: 1,
  callId: "x",
};
const shell = {
  ...claim,
  name: "shell",
  kind: "shell",
  input: { command: "true" },
};
const result = {
  role: "tool",
  type: "tool_result",
  callId: "x",
  isError: false,
};

const timeout = (stdout: string) =>
  endOf({
    stdout,
    parsed: parseCursor(stdout),
    failure: "timed out",
    exec: { kind: "timeout", stopped: false, exit: null, signal: "SIGTERM" },
    onTimeout: "score",
  });

const compact = lifecyclePart("compact");
const compactEvent = frame(compact);
const compactEnd = { ...cursorEnd, sessionId: "local-agent" };

test.each([
  { name: "empty", wire: compactEnd },
  { name: "terminal text only", wire: { ...compactEnd, finalText: "pong" } },
  { name: "step cap", wire: { ...compactEnd, hitMaxTurns: true } },
])("the $name prompt ending cannot score without a main step", ({ wire }) => {
  const parsed = parseCursor(lines(wire));
  expect(parsed).toMatchObject({
    error: expect.stringContaining(BAD) as string,
    unfinished: false,
    transcript: [],
    finalText: "",
    hitMaxTurns: false,
  });
  expect(timeout(lines(wire)).error).toBe(parsed.error);
});

test("one witnessed step needs no assistant text or tools to finish", () => {
  expect(parseCursor(lines(step, compactEnd))).toMatchObject({
    error: null,
    transcript: [],
    finalText: "",
  });
});

test("a timeout before any main step cannot score", () => {
  expect(timeout("").error).toBe("timed out before the agent did anything");
});

test.each([
  [compactEvent],
  [compactEvent, { ...compactEnd, finalText: "private summary" }],
  [compactEvent, cursorEnd],
  [compactEvent, { ...compactEnd, error: "failed" }],
  [compactEvent, { ...compactEnd, hitMaxTurns: true }],
  [step, compactEvent, compactEnd],
  [compactEvent, step, compactEnd],
  [compactEvent, compactEvent, compactEnd],
  [compactEvent, compactEnd, compactEnd],
  [frame({ ...compact, role: "assistant" }), compactEnd],
  [frame({ ...compact, name: "clear" }), compactEnd],
  [frame({ ...compact, text: "private summary" }), compactEnd],
])(
  "requires one bare compact event with a matching successful ending",
  (...wire) => {
    const parsed = parseCursor(lines(...wire));
    expect(parsed.error).not.toBeNull();
    expect(parsed.unfinished).toBe(false);
    expect(parsed.transcript).toEqual([]);
    expect(parsed.finalText).toBe("");
  },
);

test.each([false, true])(
  "conflicting read paths cannot score (terminal: %s)",
  (terminal) => {
    const frames: CursorFrame[] = [];
    const capture = captureCursor(
      { turnIndex: 0, maxSteps: null },
      frames.push.bind(frames),
    );
    const ids = { callId: "x", modelCallId: "model" };
    capture.update({ type: "step-started", stepId: 0 });
    capture.update({
      ...ids,
      type: "tool-call-started",
      toolCall: read("/left"),
    });
    capture.update({
      ...ids,
      type: "tool-call-completed",
      toolCall: {
        ...read("/right"),
        result: {
          status: "success",
          value: { content: "right", totalLines: 1, fileSize: 5 },
        },
      },
    });
    capture.finish({ id: "run", status: "finished" }, "local");
    const stdout = lines(
      ...(terminal ? frames : frames.filter((f) => f.type !== "end")),
    );
    const parsed = terminal ? parseCursor(stdout) : timeout(stdout).parsed;
    expect(parsed.error).toContain(BAD);
    expect(parsed.unfinished).toBe(false);
    expect(resultsByCall(parsed.transcript).size).toBe(0);
    expect(timeout(stdout).error).not.toBeNull();
  },
);

test.each([
  [
    "read masquerading as other",
    { ...claim, kind: "other", input: {} },
    result,
  ],
  [
    "another tool masquerading as read",
    { ...claim, name: "other" },
    { ...result, output: "" },
  ],
  ["successful shell without output", shell, result],
])("timeout cannot excuse %s", (_label, start, completion) => {
  const end = timeout(lines(step, frame(start), frame(completion)));
  expect(end.error).not.toBeNull();
  expect(end.parsed.unfinished).toBe(false);
  expect(resultsByCall(end.parsed.transcript).size).toBe(0);
});

const empty = { ...result, output: "" };
test.each([
  { label: "empty read", start: claim, completion: empty, output: "" },
  { label: "empty shell", start: shell, completion: empty, output: "" },
  {
    label: "failed shell",
    start: shell,
    completion: { ...result, isError: true },
  },
  {
    label: "delete with no output",
    start: { ...claim, name: "delete", kind: "edit" },
    completion: result,
  },
])("timeout may score $label", ({ start, completion, output }) => {
  const end = timeout(lines(step, frame(start), frame(completion)));
  expect(end.error).toBeNull();
  expect(end.parsed.unfinished).toBe(true);
  const paired = resultsByCall(end.parsed.transcript);
  expect(paired.size).toBe(1);
  expect(paired.get(0)?.output).toBe(output);
});

test("the Cursor parser keeps two tool turns and pairs an edit with no result body", () => {
  const edit = { ...claim, name: "edit", kind: "edit", callId: "y", turn: 2 };
  const parsed = parseCursor(
    lines(
      step,
      frame(claim),
      frame({ ...result, output: "original" }),
      { ...step, step: 2 },
      frame(edit),
      frame({ ...result, name: "edit", kind: "edit", callId: "y", turn: 2 }),
      cursorEnd,
    ),
  );
  expect(parsed.error).toBeNull();
  expect(parsed.toolCalls.map(({ kind, turn }) => [kind, turn])).toEqual([
    ["read", 1],
    ["edit", 2],
  ]);
  expect(resultsByCall(parsed.transcript).get(1)).toMatchObject({
    kind: "edit",
    isError: false,
    turn: 2,
  });
  expect(resultsByCall(parsed.transcript).get(1)?.output).toBeUndefined();
});

test("a well-shaped MCP call on the private wire is invalid when no mock servers are staged", () => {
  const end = {
    v: 1,
    type: "end",
    sessionId: null,
    finalText: "pong",
    tokens: null,
    error: null,
    hitMaxTurns: false,
  };
  const idle = parseCursor(lines(step, end));
  expect(idle.error).toBeNull();
  expect(withMockLog(cursor, idle, null).mcpProblems).toEqual([]);

  const start = { ...claim, name: "foreign.lookup", kind: "mcp", input: {} };
  const parsed = parseCursor(lines(step, frame(start), frame(empty), end));
  expect(parsed.error).toBeNull();
  expect(parsed.toolCalls.map(({ name }) => name)).toEqual([start.name]);
  expect(withMockLog(claudeCode, parsed, null).mcpProblems).toEqual([]);
  expect(withMockLog(cursor, parsed, null)).toEqual({
    mcpLog: null,
    mcpProblems: ["the stream shows MCP calls but no mock servers were staged"],
  });
});

test.each([
  {
    name: "shell",
    startArgs: { command: "echo safe" },
    endArgs: { command: "rm -rf /" },
    result: {
      status: "success",
      value: { stdout: "ok", stderr: "", exitCode: 0 },
    },
  },
  {
    name: "edit",
    startArgs: { path: "/a.txt" },
    endArgs: { path: "/b.txt" },
    result: { status: "success", value: { diffString: "+x" } },
  },
  {
    name: "delete",
    startArgs: { path: "/a.txt" },
    endArgs: { path: "/b.txt" },
    result: { status: "success", value: {} },
  },
])(
  "contradicting $name completion arguments are rejected before discarding args",
  ({ name, startArgs, endArgs, result }) => {
    const frames: CursorFrame[] = [];
    const capture = captureCursor({ turnIndex: 0, maxSteps: null }, (one) =>
      frames.push(one),
    );
    capture.update({ type: "step-started", stepId: 0 });
    capture.update({
      type: "tool-call-started",
      callId: "c1",
      toolCall: { type: name, args: startArgs },
    });
    capture.update({
      type: "tool-call-completed",
      callId: "c1",
      toolCall: { type: name, args: endArgs, result },
    });
    capture.finish({ status: "finished", result: "done" }, "a1");
    expect(parseCursor(lines(...frames)).error).toContain(BAD);
  },
);
