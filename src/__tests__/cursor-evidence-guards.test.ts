import path from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import { captureCursor } from "../harnesses/cursor/capture.js";
import * as runtime from "../harnesses/cursor/runtime.js";
import type { CursorFrame } from "../harnesses/cursor/stream.js";
import { parseCursor } from "../harnesses/cursor/stream.js";
import { loadCases } from "../cases/cases.js";
import { planRejudge } from "../rejudge/rejudge-plan.js";
import { rescoreAll } from "../rejudge/rejudge-run.js";
import { inputHash } from "../input-hash.js";
import { skillEvents } from "../skill-events.js";
import { FIXED, resultsIn, scoredWith } from "../testing/rejudge.js";
import { sandbox } from "../testing/sandbox.js";
import { lines } from "../testing/streams.js";
import cursor from "../harnesses/cursor/index.js";

const BAD = "invalid or incomplete Cursor SDK evidence";

test.each([
  {
    label: "glob globPattern mismatch",
    name: "glob",
    startArgs: { globPattern: "*.ts", targetDirectory: "src" },
    endArgs: { globPattern: "*.md", targetDirectory: "src" },
    result: { status: "success", value: { files: [] } },
  },
  {
    label: "shell missing command on both events",
    name: "shell",
    startArgs: {},
    endArgs: {},
    result: {
      status: "success",
      value: { stdout: "", stderr: "", exitCode: 0 },
    },
  },
  {
    label: "edit missing path on both events",
    name: "edit",
    startArgs: {},
    endArgs: {},
    result: { status: "success", value: { diffString: "" } },
  },
  {
    label: "task completion changing model and prompt",
    name: "task",
    startArgs: { prompt: "first", model: "m1" },
    endArgs: { prompt: "second", model: "m2" },
    result: { status: "success", value: {} },
  },
])("captureCursor rejects $label", ({ name, startArgs, endArgs, result }) => {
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
});

test("mutating an SDK args object between start and completion is caught", () => {
  const frames: CursorFrame[] = [];
  const capture = captureCursor({ turnIndex: 0, maxSteps: null }, (one) =>
    frames.push(one),
  );
  const shared = { command: "echo safe" };
  capture.update({ type: "step-started", stepId: 0 });
  capture.update({
    type: "tool-call-started",
    callId: "c1",
    toolCall: { type: "shell", args: shared },
  });
  shared.command = "rm -rf /";
  capture.update({
    type: "tool-call-completed",
    callId: "c1",
    toolCall: {
      type: "shell",
      args: shared,
      result: {
        status: "success",
        value: { stdout: "ok", stderr: "", exitCode: 0 },
      },
    },
  });
  capture.finish({ status: "finished", result: "done" }, "a1");
  expect(parseCursor(lines(...frames)).error).toContain(BAD);
});

test("forged task dispatch metadata contradicting input is rejected on the private wire", () => {
  const forged = lines(
    { v: 1, type: "step", step: 1 },
    {
      v: 1,
      type: "event",
      event: {
        role: "assistant",
        type: "tool_call",
        callId: "0:t1",
        name: "task",
        kind: "subagent",
        input: { prompt: "go", model: "real-model" },
        dispatch: { type: null, model: "forged-model", effort: null },
        turn: 1,
      },
    },
    {
      v: 1,
      type: "event",
      event: {
        role: "tool",
        type: "tool_result",
        callId: "0:t1",
        name: "task",
        turn: 1,
        isError: false,
      },
    },
    {
      v: 1,
      type: "end",
      sessionId: "a1",
      finalText: "done",
      tokens: null,
      error: null,
      hitMaxTurns: false,
    },
  );
  expect(parseCursor(forged).error).toContain(BAD);
});

test("failed shell read does not earn a skill load while a successful retry does", () => {
  const box = sandbox();
  const skillFile = box.write(
    "skills/greet/SKILL.md",
    "---\nname: greet\n---\n",
  );
  const subject = { skillDirs: { greet: path.dirname(skillFile) } };
  const calls = [
    {
      name: "shell",
      kind: "shell" as const,
      input: { command: `cat ${skillFile}` },
      index: 0,
    },
    {
      name: "shell",
      kind: "shell" as const,
      input: { command: `cat ${skillFile}` },
      index: 1,
    },
  ];
  const events = skillEvents(calls, subject, {
    workspace: box.root,
    home: box.root,
    pathOf: () => null,
    failed: new Set([0]),
  });
  expect(events).toEqual([
    {
      skill: "greet",
      via: "shell_read",
      index: 1,
      resolved: true,
      type: "load",
    },
  ]);
});

test("offline deterministic rejudge never calls cursorRuntime even when actor or prior judge was cursor", async () => {
  const scored = await scoredWith([FIXED]);
  const { box, out } = scored;
  const cases = loadCases(path.join(box.root, "cases/evals"), "**", {
    prefix: "cases",
  });
  const [caseDef] = cases;
  const stored = resultsIn(out);
  const [original] = stored.records;
  if (!caseDef || !original) throw new Error("expected fixture");
  const model = "gemini-4-neon";
  const hash = inputHash(caseDef, {
    harness: "cursor",
    runtime: "@cursor/sdk@1.6.0",
    model,
    historyMode: null,
  });
  const results = {
    ...stored,
    harnesses: ["cursor"],
    model,
    judge: "cursor, model grader",
    meta: {
      ...stored.meta,
      judge: { via: "harness" as const, harness: "cursor", model: "grader" },
    },
    records: [
      { ...original, harness: "cursor", inputHash: hash, historyMode: null },
    ],
  };
  const spy = vi.spyOn(runtime, "cursorRuntime").mockReturnValue(null);
  onTestFinished(() => {
    spy.mockRestore();
  });
  const plan = planRejudge(results, {
    all: cases,
    selection: {},
    harnesses: [{ harness: cursor }],
  });
  const rescored = await rescoreAll(
    { dir: out, results, keys: new Map() },
    plan,
    { cases: [path.join(box.root, "cases/evals")], casesFrom: "flag" },
  );
  expect(rescored.records[0]?.score).toBe(1);
  expect(spy).not.toHaveBeenCalled();
});
