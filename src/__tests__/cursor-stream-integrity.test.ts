import { expect, test } from "vitest";
import { captureCursor, parseCursor } from "../harnesses/cursor-stream.js";
import type { CursorFrame } from "../harnesses/cursor-stream.js";
import { endOf } from "../session-end.js";
import { lines } from "../testing/streams.js";
import { resultsByCall } from "../transcript.js";

const read = (path: string) => ({ type: "read", args: { path } });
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
    expect(parsed.error).toBe("invalid or incomplete Cursor SDK evidence");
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
