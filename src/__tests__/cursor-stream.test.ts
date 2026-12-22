import { expect, test } from "vitest";
import { captureCursor } from "../harnesses/cursor/capture.js";
import { countCursorTurns, parseCursor } from "../harnesses/cursor/stream.js";
import type { CursorFrame } from "../harnesses/cursor/stream.js";
import { NOT_REPORTED } from "../harnesses/shared.js";
import { endOf } from "../session/session-end.js";
import { lines } from "../testing/streams.js";
import {
  callPart,
  callsOf,
  failedCalls,
  resultPart,
  resultsByCall,
  textPart,
} from "../transcript.js";
import { turnWatch } from "../turn-watch.js";

const SESSION = "local-agent";
const FINISHED = { id: "run", status: "finished" };
const PRIVATE = "not for the transcript";
const END = {
  v: 1,
  type: "end",
  sessionId: SESSION,
  finalText: "",
  tokens: null,
  error: null,
  hitMaxTurns: false,
};

const stepStart = (stepId: number) => ({ type: "step-started", stepId });
const stepEnd = (stepId: number) => ({
  type: "step-completed",
  stepId,
  stepDurationMs: 200,
});
const text = (value: string) => ({ type: "text-delta", text: value });
const failed = { status: "error", error: { message: PRIVATE } };
const success = (value: object) => ({ status: "success", value });
const read = (content: string) =>
  success({ content, totalLines: 1, fileSize: content.length });
const tool = (
  callId: string,
  toolCall: { type: string; args: object },
  result?: unknown,
) => ({
  type: result === undefined ? "tool-call-started" : "tool-call-completed",
  callId,
  modelCallId: "model",
  toolCall: { ...toolCall, result },
});
const file = (id: string, result?: unknown) =>
  tool(id, { type: "read", args: { path: `/${id}.txt` } }, result);

/**
 * Collects the exact frames the worker would write, without loading the SDK.
 * @param turnIndex - The worker's zero-based user turn.
 * @param maxSteps - The SDK step cap for this request, or null for none.
 * @returns The capture interface and helpers to feed and read the private wire.
 */
function collect(turnIndex = 0, maxSteps: number | null = null) {
  const frames: CursorFrame[] = [];
  const wire = captureCursor({ turnIndex, maxSteps }, frames.push.bind(frames));
  return {
    finish: (result: unknown = FINISHED) => {
      wire.finish(result, SESSION);
    },
    feed: (...updates: unknown[]) => {
      for (const delta of updates) wire.update(delta);
    },
    stdout: () => lines(...frames),
  };
}

/**
 * Applies the same end policy that handles a stopped worker in the runner.
 * @param stdout - The worker's private stream, possibly cut short.
 * @param timeout - Whether the runner timed out instead of seeing a normal exit.
 * @returns The scoring decision and parsed evidence.
 */
const ending = (stdout: string, timeout = false) =>
  endOf({
    stdout,
    parsed: parseCursor(stdout),
    failure: timeout ? "timed out" : null,
    exec: {
      kind: timeout ? "timeout" : null,
      stopped: false,
      exit: timeout ? null : 0,
      signal: timeout ? "SIGTERM" : null,
    },
    onTimeout: "score",
  });

test("committed reads keep start order, errors and visible text", () => {
  const capture = collect();
  capture.feed(
    stepStart(0),
    file("left"),
    file("right"),
    file("right", read("right")),
    file("left", read("left")),
    stepEnd(0),
    stepStart(1),
    text("D1_"),
    { type: "thinking-delta", text: PRIVATE },
    text("CHECKPOINT"),
    file("third"),
    file("missing"),
    file("missing", failed),
    stepEnd(1),
    stepStart(2),
    file("third", read("third")),
    text("D1_DONE"),
    stepEnd(2),
  );
  capture.finish({
    ...FINISHED,
    result: "D1_DONE",
    usage: {
      inputTokens: 5396,
      outputTokens: 109,
      cacheReadTokens: 3265,
      reasoningTokens: 97,
    },
  });
  const parsed = parseCursor(capture.stdout());
  expect(parsed).toMatchObject({
    sessionId: SESSION,
    finalText: "D1_DONE",
    costUsd: null,
  });
  expect(parsed.toolCalls.map((c) => c.turn)).toEqual([1, 1, 2, 2]);
  const results = resultsByCall(parsed.transcript);
  expect(results.get(0)?.output).toBe("left");
  expect(results.get(2)?.turn).toBe(2);
  expect([...failedCalls(parsed.transcript)]).toEqual([3]);
  expect(
    parsed.transcript.filter((e) => e.type === "text").map((e) => e.text),
  ).toEqual(["D1_CHECKPOINT", "D1_DONE"]);
  expect(parsed.tokens).toEqual({ input: 5396, output: 109 });
  expect(parsed.toolCalls).toEqual(callsOf(parsed.transcript));
  expect(parsed.loaded).toEqual(NOT_REPORTED);
  expect(capture.stdout()).not.toContain(PRIVATE);
});

test("the cap leaves a completed read scoreable", () => {
  const limit = {
    status: "error",
    error: { code: "run_limit_reached", message: PRIVATE },
  };
  const capture = collect(0, 1);
  capture.feed(
    stepStart(0),
    { ...file("partial"), type: "partial-tool-call" },
    stepStart(0),
    {
      type: "tool-call-delta",
      callId: "child-task",
      modelCallId: "model",
      taskUpdate: stepStart(100),
    },
    file("left"),
    file("left", read("left")),
  );
  capture.finish(limit);
  const stdout = capture.stdout();
  const end = ending(stdout);
  expect(end).toMatchObject({ stoppedBy: "maxTurns", error: null });
  expect(end.parsed.toolCalls.map((c) => c.name)).toEqual(["read"]);
  expect(end.parsed.tokens).toBeNull();

  const watch = turnWatch({ countTurns: countCursorTurns }, 1);
  watch?.onStdout('{"v":1,"type":"step","step":1}\n');
  for (const chunk of stdout.match(/[\s\S]{1,17}/g) ?? []) {
    expect(watch?.onStdout(chunk)).toBe("continue");
  }
  expect(watch?.turns()).toBe(1);
  expect(stdout).not.toContain(PRIVATE);

  const uncapped = collect();
  uncapped.finish(limit);
  expect(ending(uncapped.stdout()).error).toBe(
    "Cursor SDK run did not finish successfully",
  );
});

test("a lost completion cannot earn a score", () => {
  const capture = collect();
  capture.feed(stepStart(0), file("left"));
  const lost = capture.stdout();
  capture.feed(file("left", read("left")), stepEnd(0));
  const complete = capture.stdout();
  expect(ending(lost, true).error).not.toBeNull();
  expect(ending(`${lost}\n${lines(END)}`, true).error).not.toBeNull();

  const cleanCut = ending(complete, true);
  expect(cleanCut.error).toBeNull();
  expect(cleanCut.parsed.unfinished).toBe(true);
});

const frame = (event: object) => ({ v: 1, type: "event", event });
const claim = callPart(
  { read: "read" },
  { name: "read", callId: "x", input: { path: "/left" } },
  { turn: 1 },
);
const answer = resultPart("x", "", { isError: false });

test.each([
  "{nope",
  lines({ v: 1, type: "step", step: 0 }),
  lines({ v: 2, type: "step", step: 2 }),
  lines(frame(textPart("wrong step", { turn: 2 }))),
  lines(frame({ ...claim, callId: "" })),
  lines(frame(answer)),
  lines(frame(claim), frame(claim)),
  lines(frame(claim), frame({ ...answer, output: undefined })),
  lines(frame(claim), frame({ ...answer, kind: "shell" })),
  lines(frame(claim), frame({ ...answer, turn: 2 })),
  lines({ v: 1, type: "step", step: 3 }),
  lines(END, END),
  lines({ ...END, hitMaxTurns: true, error: "failed" }),
  lines(END, { v: 1, type: "step", step: 2 }),
])("a timeout cannot excuse %s", (malformed) => {
  const end = ending(`{"v":1,"type":"step","step":1}\n${malformed}`, true);
  expect(end.error).not.toBeNull();
  expect(end.parsed.unfinished).toBe(false);
});

test.each([
  null,
  {},
  stepStart(-1),
  stepEnd(2),
  { type: "text-delta", text: 10 },
  { ...file("x"), callId: "" },
  { ...file("x"), toolCall: null },
  tool("x", { type: "", args: {} }),
  tool("x", { type: "read", args: {} }),
  file("x", read("orphan")),
  file("left", null),
  file("left", { status: "lost" }),
  file("left", success({})),
])("malformed SDK evidence fails immediately: %j", (delta) => {
  const capture = collect();
  capture.feed(stepStart(0), file("left"), delta, text(PRIVATE));
  capture.finish();
  const stdout = capture.stdout();
  expect(ending(stdout, true).error).not.toBeNull();
  expect(stdout.match(/"type":"end"/g)).toHaveLength(1);
  expect(stdout).not.toContain(PRIVATE);
});

test("reusing an SDK ID in another user turn preserves each result", () => {
  const events = ["first", "next"].flatMap((reply, index) => {
    const capture = collect(index);
    capture.feed(stepStart(0), file("left"), file("left", read(reply)));
    capture.finish();
    return parseCursor(capture.stdout()).transcript;
  });
  expect([...resultsByCall(events).values()].map((e) => e.output)).toEqual([
    "first",
    "next",
  ]);
  expect(new Set(events.map((e) => e.callId)).size).toBe(2);
});

const shell = { exitCode: 7, stdout: "out", stderr: "err", executionTime: 123 };
const grep = {
  activeEditorResult: { type: "files", output: { files: ["match"], count: 1 } },
};

test("tool evidence preserves native output and timing without private data", () => {
  const capture = collect();
  const task = {
    description: "Inspect",
    prompt: "Read a note",
    subagentType: { kind: "custom", name: "inspector" },
    model: "fixture-model",
  };
  const taskResult = {
    durationMs: 456,
    resultSuffix: "Task footer",
    conversationSteps: [{ type: "thinking", text: PRIVATE }],
  };
  capture.feed(stepStart(0));
  const specs = {
    shell: [{ command: "fixture" }, shell],
    edit: [{ path: "/file" }, { diffString: "+line" }],
    delete: [{ path: "/gone" }, { fileSize: 1 }],
    grep: [{ pattern: "match" }, grep],
    glob: [{ globPattern: "*.txt" }, { files: ["found.txt"] }],
    ls: [{ path: "/dir" }, { directoryTreeRoot: { absPath: "/dir" } }],
    task: [task, taskResult],
    updateTodos: [{}, {}],
  } satisfies Record<string, [object, object]>;
  for (const [type, [args, payload]] of Object.entries(specs)) {
    const call = { type, args };
    capture.feed(tool(type, call), tool(type, call, success(payload)));
  }
  capture.feed(file("nested"), file("nested", success(failed)));
  capture.finish();

  const parsed = parseCursor(capture.stdout());
  expect(parsed.error).toBeNull();
  expect(parsed.toolCalls.map((c) => c.kind).join(" ")).toBe(
    "shell edit edit search search search subagent other read",
  );
  expect(parsed.toolCalls[0]?.durationMs).toBe(123);
  expect(parsed.toolCalls[1]?.durationMs).toBeUndefined();
  expect(parsed.toolCalls[6]).toMatchObject({
    input: task,
    durationMs: 456,
    dispatch: { type: "inspector", model: "fixture-model", effort: null },
  });
  const outputs = [...resultsByCall(parsed.transcript).values()].map(
    (e) => e.output,
  );
  expect(outputs.slice(0, 3)).toEqual(["out\nerr", "+line", undefined]);
  expect(outputs.slice(3, 7).join(" ")).toContain(
    '["found.txt"] {"absPath":"/dir"} Task footer',
  );
  expect([...failedCalls(parsed.transcript)]).toEqual([0, 8]);
  expect(capture.stdout()).not.toContain(PRIVATE);
});
