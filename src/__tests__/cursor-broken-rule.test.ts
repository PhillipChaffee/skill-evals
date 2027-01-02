import { expect, test } from "vitest";
import { captureCursor } from "../harnesses/cursor/capture.js";
import type { CursorFrame } from "../harnesses/cursor/stream.js";
import { parseCursor } from "../harnesses/cursor/stream.js";
import { lines } from "../testing/streams.js";

const PREFIX = "invalid or incomplete Cursor SDK evidence: ";
// What the agent was told, did and saw. No error may quote any of it.
const SECRET = "the-private-words";
const ID = "c1";

const step = (at: number) => ({ v: 1, type: "step", step: at });
const event = (fields: object) => ({ v: 1, type: "event", event: fields });
const call = (fields: object = {}) =>
  event({
    role: "assistant",
    type: "tool_call",
    callId: ID,
    name: "read",
    kind: "read",
    input: { path: SECRET },
    turn: 1,
    ...fields,
  });
const result = (fields: object = {}) =>
  event({
    role: "tool",
    type: "tool_result",
    callId: ID,
    isError: false,
    output: SECRET,
    ...fields,
  });
const text = (turn: number) =>
  event({ role: "assistant", type: "text", text: SECRET, turn });
const compact = event({ role: "system", type: "lifecycle", name: "compact" });
const end = {
  v: 1,
  type: "end",
  sessionId: "s",
  finalText: SECRET,
  tokens: null,
  error: null,
  hitMaxTurns: false,
};

test.each<[string, unknown[]]>([
  ["a line is not a version 1 JSON frame", [{ ...step(1), v: 2 }]],
  ["a step, end or unknown frame is malformed", [{ ...end, tokens: SECRET }]],
  ["a step is out of order", [step(2)]],
  ["a frame follows the end frame", [step(1), end, step(2)]],
  ["a frame follows a compaction", [compact, step(1)]],
  ["a compaction follows a step", [step(1), compact]],
  ["a text is not of the latest step", [step(1), text(2)]],
  ["an event is malformed", [step(1), event({ type: "text", text: SECRET })]],
  ['an event of tool "read" is malformed', [step(1), call({ input: SECRET })]],
  [
    "an event of an unnamed tool is malformed",
    [step(1), call({ name: `read ${SECRET}` })],
  ],
  [
    'a call of tool "read" is not of the latest step',
    [step(1), call({ turn: 2 })],
  ],
  [
    'a call of tool "read" repeats an earlier call ID',
    [step(1), call(), result(), call()],
  ],
  ['a call of tool "read" has no result', [step(1), call(), end]],
  [
    "a result of an unnamed tool answers no open call",
    [step(1), result(), end],
  ],
  [
    'a result of tool "read" has no output',
    [step(1), call(), result({ output: undefined })],
  ],
  [
    'a result contradicts the kind, name or step of its call of tool "read"',
    [step(1), call(), result({ name: "shell" })],
  ],
  ["the end frame does not fit the steps before it", [end]],
])("a stream that cannot be scored says: %s", (rule, frames) => {
  expect(parseCursor(lines(...frames)).error).toBe(`${PREFIX}${rule}`);
});

const started = (type: unknown, args: unknown, callId: unknown = ID) => ({
  type: "tool-call-started",
  callId,
  toolCall: { type, args },
});
const completed = (type: string, args: unknown, outcome: unknown) => ({
  type: "tool-call-completed",
  callId: ID,
  toolCall: { type, args, result: outcome },
});
const success = (value: object) => ({ status: "success", value });
const begin = { type: "step-started", stepId: 0 };
const command = { command: SECRET };
const mcp = { providerIdentifier: "desk", toolName: "look", args: command };
const withGetter = {
  get path(): string {
    throw new TypeError(SECRET);
  },
};

test.each<[string, unknown[]]>([
  ["an update has no type", [SECRET]],
  ["a step has no ID", [{ ...begin, stepId: SECRET }]],
  ["a step ended that did not start", [{ type: "step-completed", stepId: 4 }]],
  [
    "a text has no text or precedes the first step",
    [{ type: "text-delta", text: SECRET }],
  ],
  [
    'an update of tool "shell" has no call ID',
    [begin, started("shell", command, "")],
  ],
  [
    'a call of tool "shell" came before the first step',
    [started("shell", command)],
  ],
  [
    'a result of tool "shell" answers no open call',
    [begin, completed("shell", command, success({}))],
  ],
  [
    'a result of tool "shell" does not repeat the arguments of its call',
    [
      begin,
      started("shell", command),
      completed("shell", { command: "other" }, success({})),
    ],
  ],
  [
    'incomplete Cursor shell result (tool "shell")',
    [
      begin,
      started("shell", command),
      completed("shell", command, success({ stdout: SECRET })),
    ],
  ],
  [
    'missing Cursor identifying argument (tool "read")',
    [begin, started("read", { note: SECRET })],
  ],
  [
    "missing Cursor tool call (an unnamed tool)",
    [begin, { type: "tool-call-started", callId: ID, toolCall: SECRET }],
  ],
  [
    "invalid Cursor tool call (an unnamed tool)",
    [begin, started(`${SECRET} !`, SECRET)],
  ],
  [
    'an update cannot be read (tool "read")',
    [begin, started("read", withGetter)],
  ],
  [
    'invalid Cursor MCP invocation (tool "mcp")',
    [begin, started("mcp", { ...mcp, providerIdentifier: "elsewhere" })],
  ],
  [
    'missing Cursor MCP text (tool "desk.look")',
    [
      begin,
      started("mcp", mcp),
      completed("mcp", mcp, success({ isError: false, content: [] })),
    ],
  ],
])("the worker stops at a bad update and says: %s", (rule, updates) => {
  const frames: CursorFrame[] = [];
  const capture = captureCursor(
    { turnIndex: 0, maxSteps: null, servers: { desk: {} } },
    (one) => frames.push(one),
  );
  for (const update of updates) capture.update(update);
  capture.finish({ status: "finished", result: SECRET }, "a1");
  expect(frames.at(-1)).toMatchObject({ error: `${PREFIX}${rule}` });
  // The parent keeps the worker's reason, also when the worker stopped with a call open.
  expect(parseCursor(lines(...frames)).error).toBe(`${PREFIX}${rule}`);
  expect(`${PREFIX}${rule}`).not.toContain(SECRET);
});

test("another error of the worker does not hide that a call has no result", () => {
  const frames = [step(1), call(), { ...end, finalText: "", error: SECRET }];
  expect(parseCursor(lines(...frames)).error).toBe(
    `${PREFIX}a call of tool "read" has no result`,
  );
});
