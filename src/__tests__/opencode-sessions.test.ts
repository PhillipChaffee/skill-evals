import { expect, test } from "vitest";
import { failedCalls } from "../transcript.js";
import { ranBy } from "../testing/harness-run.js";
import { fixture } from "../testing/sandbox.js";
import { lines, parseText } from "../testing/streams.js";

const STREAM = fixture("opencode-subagent.stream.jsonl");
const EXPORT = fixture("opencode-subagent.export.json");
const CHILD = "id-005";
const TYPE = "kit:researcher";
const COMPLETED = "completed";

/**
 * Makes a stand-in for OpenCode that prints one stream, and one session when it is asked to export it.
 * @param stream - What `run` does.
 * @param exported - What `export` does.
 * @returns The body of the stand-in.
 */
const opencode = (stream: string, exported: string): string =>
  `if [ "$1" = export ]; then ${exported}; else ${stream}; fi`;

const task = (sessionID: string, child: string, status = COMPLETED) => ({
  type: "tool_use",
  sessionID,
  part: {
    id: `prt_${child}`,
    type: "tool",
    tool: "task",
    callID: `call_${child}`,
    state: {
      status,
      input: { prompt: "do it", subagent_type: TYPE },
      metadata: { sessionId: child },
      ...(status === COMPLETED && { output: "done" }),
    },
  },
});
const step = (sessionID: string, cost = 0.5) => [
  { type: "step_start", sessionID, part: {} },
  {
    type: "step_finish",
    sessionID,
    part: {
      cost,
      tokens: {
        input: 10,
        output: 2,
        reasoning: 3,
        cache: { read: 4, write: 1 },
      },
    },
  },
];
const shell = (id: string, status = COMPLETED) => ({
  id,
  type: "tool",
  tool: "bash",
  callID: `call_${id}`,
  state: { status, input: { command: id } },
});
const session = (...parts: object[]) =>
  JSON.stringify({ messages: [{ info: { role: "assistant" }, parts }] });

test("what a real subagent did is in the record, after the call that started it and before its result", async () => {
  const { parsed, error, stdout } = await ranBy(
    "opencode",
    opencode(
      `cat ${STREAM}`,
      `[ "$2 $3" = "--pure ${CHILD}" ] && cat ${EXPORT}`,
    ),
  );
  expect(error).toBeNull();
  expect(
    parsed.transcript.map(({ type, name, agent }) => [type, name, agent.type]),
  ).toEqual([
    ["tool_call", "task", "main"],
    ["tool_call", "skill", "general"],
    ["tool_result", "skill", "general"],
    ["tool_call", "write", "general"],
    ["tool_result", "write", "general"],
    ["text", undefined, "general"],
    ["tool_result", "task", "main"],
    ["text", undefined, "main"],
  ]);
  expect(parsed.toolCalls[1]?.agent).toEqual({
    id: "id-004",
    type: "general",
    parent: "main",
    depth: 1,
  });
  expect(parsed.finalText).toBe("done");
  // The main session's two steps and the subagent's three, each with its cached and its reasoning tokens.
  expect(parsed.agentTokens).toEqual({
    main: { input: 15643, output: 221 },
    "id-004": { input: 19052, output: 145 },
  });
  expect(parsed.tokens).toEqual({ input: 34695, output: 366 });
  // The saved stream is the whole record: reading it again gives the same run.
  expect(parseText("opencode", stdout).transcript).toEqual(parsed.transcript);
});

test("a subagent's session that cannot be read makes the run invalid, and the reason names it", async () => {
  const { error } = await ranBy(
    "opencode",
    opencode(`cat ${STREAM}`, "echo 'Session not found' >&2; exit 1"),
  );
  expect(error).toBe(
    `could not read the session ${CHILD} of a subagent from OpenCode, so what it did is not known: exit 1: Session not found`,
  );
});

test("an export longer than a pipe's buffer is read whole", async () => {
  const long = {
    ...shell("long"),
    state: { status: COMPLETED, output: "x" },
  };
  const { parsed } = await ranBy(
    "opencode",
    opencode(
      `echo '${lines(...step("main"), task("main", "kid"))}'`,
      `node -e '
        const one = ${session(long)};
        one.messages[0].parts[0].state.output = "x".repeat(1e6);
        process.stdout.write(JSON.stringify(one));
        process.exit()'`,
    ),
  );
  expect(parsed.error).toBeNull();
  expect(parsed.transcript[2]).toMatchObject({ name: "bash", bytes: 1e6 });
});

test("a run stopped at its limit keeps the tools that were running, a subagent's included", async () => {
  const running = task("main", "kid", "running").part;
  const { parsed, error, stoppedBy } = await ranBy(
    "opencode",
    opencode(
      `echo '${lines(...step("main"))}'; exec sleep 30`,
      `case $3 in
        main) echo '${session({ ...shell("first") }, running, shell("unwritten", "pending"))}';;
        kid) echo '${session(shell("deep", "running"))}';;
      esac`,
    ),
    { timeoutSeconds: 1, onTimeout: "score" },
  );
  expect({ error, stoppedBy }).toEqual({ error: null, stoppedBy: "timeout" });
  expect(
    parsed.toolCalls.map(({ name, input, agent }) => [
      name,
      input,
      agent?.type,
    ]),
  ).toEqual([
    ["bash", { command: "first" }, "main"],
    ["task", expect.anything(), "main"],
    ["bash", { command: "deep" }, "researcher"],
  ]);
});

test("a subagent's own subagent is one level deeper, and no two sessions share a turn or a cost", () => {
  const call = (sessionID: string, id: string) => ({
    type: "tool_use",
    sessionID,
    part: shell(id),
  });
  const parsed = parseText(
    "opencode",
    lines(
      ...step("main"),
      task("main", "a"),
      ...step("a", 0.25),
      task("a", "b"),
      call("a", "after"),
      ...step("b", 0.125),
      call("b", "deepest"),
    ),
  );
  expect(
    parsed.toolCalls.map(({ agent, turn, dispatch }) => [
      agent?.id,
      agent?.depth,
      turn,
      dispatch?.type,
    ]),
  ).toEqual([
    ["main", 0, 1, TYPE],
    ["call_a", 1, 2, TYPE],
    ["call_b", 2, 3, undefined],
    ["call_a", 1, 2, undefined],
  ]);
  expect(parsed.costUsd).toBe(0.875);
  expect(failedCalls(parsed.transcript).size).toBe(0);
});

test.each([
  ["*** Update File: a\n@@\n-x\n+y\n*** Add File: b\n+z", "edit"],
  ["*** Delete File: a", "edit"],
  ["*** Add File: b\n+*** not a header", "write"],
  ["garbage", "edit"],
])("the patch %j has the kind %s", (patch, kind) => {
  const patchText = `*** Begin Patch\n${patch}\n*** End Patch`;
  const parsed = parseText(
    "opencode",
    lines({
      type: "tool_use",
      part: {
        tool: "apply_patch",
        callID: "c",
        state: { input: { patchText } },
      },
    }),
  );
  expect(parsed.toolCalls).toMatchObject([{ kind, input: { patchText } }]);
});
