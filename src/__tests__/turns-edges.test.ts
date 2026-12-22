import { expect, test } from "vitest";
import type { Check, Outcome } from "../checks/index.js";
import claudeCode from "../harnesses/claude-code/index.js";
import { parseCursor } from "../harnesses/cursor/stream.js";
import { lines } from "../testing/streams.js";
import { session } from "../session/session.js";
import { lacking } from "../testing/lacking.js";
import { sandbox } from "../testing/sandbox.js";
import { emptyParse, mergeTurns } from "../turns/turn-merge.js";
import { slicesOf, storedSlices, viewFor } from "../turns/turn-outcome.js";
import type { Turn } from "../turns/turn-spec.js";

const CHECKS: Check[] = [];

const say = (text: string): Turn => ({
  prompt: text,
  file: `${text}.md`,
  checks: CHECKS,
});

/**
 * Runs two turns through the session runner with the fake harness.
 * @param more - What differs from a plain run.
 * @param more.invoke - Makes the second turn an invocation.
 * @param more.total - The seconds all turns may take.
 * @param more.onTimeout - What a timeout means.
 * @returns What the session produced.
 */
function played(more: {
  invoke?: boolean;
  total?: number;
  onTimeout?: "score";
}) {
  const box = sandbox();
  const turns: Turn[] = [
    say("one"),
    more.invoke ? { invoke: { skill: "bug-fix" }, checks: CHECKS } : say("two"),
  ];
  return session(
    {
      // Without a user syntax, an invocation has no text to send.
      harness: more.invoke ? lacking(claudeCode, "userInvoke") : claudeCode,
      bin: String(box.env["SKILL_EVALS_BIN_CLAUDE_CODE"]),
      subject: null,
      prompt: "unused",
      turns,
      timeoutSeconds: 30,
      totalTimeoutSeconds: more.total,
      onTimeout: more.onTimeout,
    },
    (result) => result,
  );
}

test("an invocation on a harness with no user syntax fails the run and names the turn", async () => {
  await expect(played({ invoke: true })).rejects.toThrow(
    "turn 2 (invoke bug-fix): claude-code has no user syntax to invoke a skill",
  );
});

test("a run with no time left for a turn stops as a timeout, which is invalid unless the case scores it", async () => {
  const invalid = await played({ total: 0 });
  expect(invalid).toMatchObject({
    stoppedBy: "timeout",
    error: "timed out after 0 s",
  });
  expect(invalid.userTurns?.map(({ skipped }) => skipped)).toEqual([
    "stopped",
    "stopped",
  ]);
  const scored = await played({ total: 0, onTimeout: "score" });
  expect(scored).toMatchObject({ stoppedBy: "timeout", error: null });
});

const OUTCOME = { turns: undefined } as unknown as Outcome;

test("a check of a turn that a stored run has no record of scores 0 with the reason", () => {
  const check: Check = { type: "tool_called", weight: 1, turn: 2 };
  expect(viewFor(check, OUTCOME)).toBe("turn 2 has no record");
  const ofCase: Check = { type: "tool_called", weight: 1 };
  expect(viewFor(ofCase, OUTCOME)).toBe(OUTCOME);
  const run = {
    toolCalls: [],
    skillEvents: [],
    userTurns: [
      {
        turn: 1,
        kind: "prompt" as const,
        skipped: null,
        finalText: "a",
        loaded: null,
        sessionId: null,
      },
    ],
  };
  // A stored run from before the turns had no changes: the slice shows none, and the turn still has its text.
  expect(storedSlices(run, [])).toMatchObject({
    turns: [
      { finalText: "a", changed: { created: [], modified: [], deleted: [] } },
    ],
  });
  expect(storedSlices({ toolCalls: [], skillEvents: [] }, [])).toEqual({});
  expect(
    slicesOf({
      parsed: { toolCalls: [], transcript: [] },
      events: [],
      userTurns: run.userTurns,
      turnChanges: [],
    }),
  ).toHaveLength(1);
});

test("the merged parse keeps the last process's limit flags", () => {
  const hit = { ...emptyParse(), hitMaxTurns: true, unfinished: true };
  expect(mergeTurns([emptyParse(), hit], [true, true])).toMatchObject({
    hitMaxTurns: true,
    unfinished: true,
  });
});

const CURSOR_END = {
  v: 1 as const,
  type: "end" as const,
  sessionId: "s1",
  finalText: "ok",
  tokens: null,
  error: null,
  hitMaxTurns: false,
};

const cursorShellCall = (turn: number, callId: string) => [
  {
    v: 1,
    type: "event",
    event: {
      role: "assistant",
      type: "tool_call",
      callId,
      name: "shell",
      kind: "shell",
      input: { command: "echo hi" },
      turn,
    },
  },
  {
    v: 1,
    type: "event",
    event: {
      role: "tool",
      type: "tool_result",
      callId,
      name: "shell",
      turn,
      output: "hi",
      isError: false,
    },
  },
];

test("mergeTurns advances turn offsets across empty witnessed Cursor steps", () => {
  const emptyTurn1 = parseCursor(
    lines({ v: 1, type: "step", step: 1 }, CURSOR_END),
  );
  const turn2 = parseCursor(
    lines(
      { v: 1, type: "step", step: 1 },
      ...cursorShellCall(1, "1:c1"),
      CURSOR_END,
    ),
  );
  expect(emptyTurn1.steps).toBe(1);
  const mergedEmpty = mergeTurns([emptyTurn1, turn2], [true, true]);
  expect(mergedEmpty.toolCalls[0]).toMatchObject({ userTurn: 2, turn: 2 });

  const trailingEmptyTurn1 = parseCursor(
    lines(
      { v: 1, type: "step", step: 1 },
      ...cursorShellCall(1, "0:c1"),
      { v: 1, type: "step", step: 2 },
      CURSOR_END,
    ),
  );
  expect(trailingEmptyTurn1.steps).toBe(2);
  const mergedTrailing = mergeTurns([trailingEmptyTurn1, turn2], [true, true]);
  expect(
    mergedTrailing.toolCalls.map(({ userTurn, turn }) => [userTurn, turn]),
  ).toEqual([
    [1, 1],
    [2, 3],
  ]);
});
