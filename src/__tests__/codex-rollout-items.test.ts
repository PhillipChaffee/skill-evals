import { execFileSync } from "node:child_process";
import { expect, test } from "vitest";
import { codex, meta } from "../testing/codex.js";
import { ranBy } from "../testing/harness-run.js";
import { lines } from "../testing/streams.js";

const MAIN = "main";
const KID = "kid";
const stream = lines(
  { type: "thread.started", thread_id: MAIN },
  { type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } },
);
const done = (item?: object) => ({
  type: "event_msg",
  payload: { type: "item_completed", thread_id: KID, item },
});
const raw = (payload: object) => ({ type: "response_item", payload });
const ran = (...rollout: object[]) =>
  ranBy("codex", codex(stream, lines(meta(KID, MAIN), ...rollout)));
const callsOf = async (...rollout: object[]) => {
  const { parsed } = await ran(...rollout);
  return parsed.toolCalls
    .filter(({ agent }) => agent?.depth === 1)
    .map(({ name, kind, input }) => [name, kind, input]);
};

test("each kind of item that Codex keeps of a subagent is the call that its stream would show", async () => {
  expect(
    await callsOf(
      done({ id: "1", type: "UserMessage" }),
      done({ id: "2", type: "CommandExecution", command: "ls -a" }),
      done({ id: "3", type: "CommandExecution" }),
      done({ id: "4", type: "ImageView", path: "a.png" }),
      done({ id: "5", type: "CollabAgentToolCall", tool: "sendInput" }),
      done({ id: "6", type: "SubAgentActivity", kind: "completed" }),
      // An item that says nothing, as a later version may write.
      done(),
    ),
  ).toMatchObject([
    ["command_execution", "shell", { command: "ls -a" }],
    ["command_execution", "shell", { command: "" }],
    ["view_image", "read", { path: "a.png" }],
    ["collab_tool_call", "other", { tool: "send_input" }],
  ]);
});

test("a command with quotes keeps its words, as a shell reads them", async () => {
  const words = ["printf", "%s", `echo 'a b' "c" \\d`];
  const [call] = await callsOf(
    done({ id: "1", type: "CommandExecution", command: words }),
  );
  const { command } = Object(call?.[2]) as { command: string };
  expect(execFileSync("/bin/sh", ["-c", command], { encoding: "utf8" })).toBe(
    words[2],
  );
});

test("what a subagent said is its own, and is not the answer of the run", async () => {
  const { parsed } = await ran(
    done({
      id: "1",
      type: "AgentMessage",
      content: [{ text: "from " }, {}, { text: "the child" }],
    }),
    done({ id: "2", type: "AgentMessage" }),
  );
  const said = parsed.transcript.filter(({ type }) => type === "text");
  expect(said[0]).toMatchObject({ text: "from the child" });
  expect(said[0]?.agent.depth).toBe(1);
  expect(parsed.finalText).toBe("");
});

test("a raw call whose arguments are no JSON keeps them as text, and an output without its call is left out", async () => {
  expect(
    await callsOf(
      raw({ type: "function_call_output", call_id: "x", output: "orphan" }),
      raw({ type: "function_call", name: "odd", arguments: "{", call_id: "1" }),
      raw({ type: "function_call_output", call_id: "1", output: "failed" }),
      raw({ type: "message" }),
    ),
  ).toMatchObject([["odd", "other", { input: "{" }]]);
});

test("a rollout that does not say its thread is left out", async () => {
  const { parsed, error } = await ranBy(
    "codex",
    codex(stream, lines({ type: "session_meta" }), "not json"),
  );
  expect(error).toBeNull();
  expect(parsed.toolCalls).toEqual([]);
});
