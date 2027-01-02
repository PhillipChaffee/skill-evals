import fs from "node:fs";
import { expect, test } from "vitest";
import { ranBy } from "../testing/harness-run.js";
import { fixture } from "../testing/sandbox.js";
import { lines, parseText } from "../testing/streams.js";

const item = (fields: object, type = "item.completed") => ({
  type,
  item: fields,
});
const call = (id: string, tool: string, type?: string) =>
  item({ id, type: "tool_call", tool }, type);
const command = (id: string) =>
  item({ id, type: "command_execution", command: "ls", aggregated_output: "" });
const STARTED = "item.started";
const MAIN = { type: "thread.started", thread_id: "main" };
const COMMAND = "CommandExecution";
const CHANGE = "FileChange";
const ENDED = {
  type: "turn.completed",
  usage: { input_tokens: 7, output_tokens: 1 },
};

/**
 * Makes a stand-in for Codex that prints one stream and keeps some rollouts.
 * @param stream - What it prints.
 * @param rollouts - What each rollout file holds.
 * @returns The body of the stand-in.
 */
const codex = (stream: string, ...rollouts: string[]): string =>
  [
    'dir="$CODEX_HOME/sessions/2027/01/02"; mkdir -p "$dir"',
    ...rollouts.map(
      (text, at) =>
        `cat > "$dir/rollout-${String(at)}.jsonl" <<'END'\n${text}\nEND`,
    ),
    `cat <<'END'\n${stream}\nEND`,
  ].join("\n");

const textOf = (name: string): string =>
  fs.readFileSync(fixture(name), "utf8").trimEnd();
const meta = (
  id: string,
  parent: string | null,
  role: string | null = null,
) => ({
  type: "session_meta",
  payload: {
    id,
    parent_thread_id: parent,
    source: { subagent: { thread_spawn: { agent_role: role } } },
  },
});

test("what a Codex subagent did is read from its rollout, each call once, after the call that started it", async () => {
  const { parsed, error, stdout } = await ranBy(
    "codex",
    codex(
      textOf("codex-subagent.stream.jsonl"),
      textOf("codex-subagent.parent.rollout.jsonl"),
      textOf("codex-subagent.child.rollout.jsonl"),
    ),
  );
  expect(error).toBeNull();
  expect(
    parsed.toolCalls.map(({ name, kind, agent }) => [name, kind, agent?.depth]),
  ).toEqual([
    ["collab_tool_call", "subagent", 0],
    // One script ran a command and viewed an image: two calls, and the script is none of its own.
    ["command_execution", "shell", 1],
    ["view_image", "read", 1],
    // A script whose tool failed has no item inside, so the script itself is what is left to show.
    ["exec", "other", 1],
    ["view_image", "read", 1],
    ["collab_tool_call", "other", 0],
    ["view_image", "read", 0],
    ["command_execution", "shell", 0],
    ["exec", "other", 0],
  ]);
  expect(parsed.toolCalls[1]?.input).toEqual({
    command: "/bin/bash -lc 'echo hi'",
  });
  expect(parsed.finalText).toBe("done");
  expect(parsed.tokens).toEqual({ input: 1000, output: 100 });
  expect(Object.values(parsed.agentTokens ?? {})).toEqual([
    { input: 600, output: 60 },
    { input: 400, output: 40 },
  ]);
  expect(parseText("codex", stdout).transcript).toEqual(parsed.transcript);
});

test("a subagent that the stream does not show is still dispatched, with its role, its running command and its own subagent", async () => {
  const raw = (payload: object) => ({ type: "response_item", payload });
  const { parsed } = await ranBy(
    "codex",
    codex(
      lines(MAIN, ENDED),
      lines(
        meta("kid", "main", "reviewer"),
        raw({
          type: "function_call",
          name: "exec_command",
          arguments: '{"cmd":"sleep 9"}',
          call_id: "c1",
        }),
        raw({ type: "function_call_output", call_id: "c1", output: "running" }),
        raw({
          type: "custom_tool_call",
          name: "apply_patch",
          input: "*** Begin Patch",
          call_id: "c2",
        }),
        raw({ type: "custom_tool_call_output", call_id: "c2", output: "bad" }),
      ),
      lines(meta("grandkid", "kid"), {
        type: "event_msg",
        payload: {
          type: "item_completed",
          thread_id: "grandkid",
          item: {
            type: CHANGE,
            id: "c3",
            changes: { "b.txt": { type: "add" } },
          },
        },
      }),
      lines(meta("stranger", "another run")),
    ),
  );
  const calls = parsed.toolCalls.map(({ kind, input, agent }) => [
    `${agent?.type ?? ""} ${String(agent?.depth)} ${kind}`,
    input,
  ]);
  expect(calls).toEqual([
    ["main 0 subagent", { tool: "spawn_agent" }],
    ["reviewer 1 shell", { command: "sleep 9" }],
    ["reviewer 1 edit", { input: "*** Begin Patch" }],
    ["reviewer 1 subagent", { tool: "spawn_agent" }],
    ["general-purpose 2 write", { changes: [{ path: "b.txt", kind: "add" }] }],
  ]);
  expect(parsed.toolCalls[0]?.dispatch?.type).toBe("reviewer");
});

test("the command of a subagent reads as the main agent's does, with its quotes, and an item that says little is kept", async () => {
  const done = (fields: object) => ({
    type: "event_msg",
    payload: { type: "item_completed", thread_id: "kid", item: fields },
  });
  const { parsed } = await ranBy(
    "codex",
    codex(
      lines(MAIN, ENDED),
      lines(
        meta("kid", "main"),
        done({
          type: COMMAND,
          id: "k1",
          command: ["/bin/bash", "-lc", "sed -n '1,9p' notes.md"],
          aggregated_output: "one",
        }),
        done({ type: COMMAND, id: "k2", command: "ls" }),
        done({ type: COMMAND, id: "k3" }),
        done({ type: CHANGE, id: "k4" }),
        done({ type: "AgentMessage", id: "k5", content: [{ text: "hi" }, {}] }),
        done({ type: "AgentMessage", id: "k6" }),
        done({ type: "SubAgentActivity", id: "k7", kind: "ended" }),
        done({ type: "Reasoning", id: "k8" }),
      ),
    ),
  );
  expect(
    parsed.toolCalls
      .filter(({ agent }) => agent?.depth === 1)
      .map(({ input }) => input),
  ).toEqual([
    {
      command: String.raw`/bin/bash -lc 'sed -n '\''1,9p'\'' notes.md'`,
    },
    { command: "ls" },
    { command: "" },
    { changes: [] },
  ]);
  const said = parsed.transcript.filter(
    ({ type, agent }) => type === "text" && agent.depth === 1,
  );
  expect(said.map(({ text }) => text)).toContain("hi");
});

test("a subagent that Codex kept no record of makes the run invalid", async () => {
  const spawn = item({
    id: "item_0",
    type: "collab_tool_call",
    tool: "spawn_agent",
    receiver_thread_ids: ["kid"],
  });
  const { error } = await ranBy("codex", codex(lines(MAIN, spawn, ENDED)));
  expect(error).toBe(
    "Codex kept no record of the subagent kid, so what it did is not known",
  );
});

test("a tool that Codex names and has no item for is a call of its kind, and an unknown one is `other`", () => {
  const { toolCalls } = parseText(
    "codex",
    lines(
      call("i0", "view_image"),
      call("i1", "apply_patch"),
      call("i2", "exec_command"),
      call("i3", "write_stdin"),
      call("i4", "constructor"),
      item({ id: "i5", type: "new_tool", query: "q", status: "completed" }),
      item({ id: "i6", type: "sub_agent_activity", kind: "completed" }),
    ),
  );
  expect(toolCalls.map(({ name, kind, input }) => [name, kind, input])).toEqual(
    [
      ["view_image", "read", {}],
      ["apply_patch", "edit", {}],
      ["exec_command", "shell", {}],
      ["write_stdin", "other", {}],
      ["constructor", "other", {}],
      ["new_tool", "other", { query: "q" }],
    ],
  );
});

test("a Code Mode script counts only when no tool ran inside it", () => {
  const names = (...events: object[]) =>
    parseText("codex", lines(...events)).toolCalls.map(({ name }) => name);
  expect(
    names(
      call("i0", "exec", STARTED),
      command("i1"),
      call("i0", "exec"),
      call("i2", "exec", STARTED),
      call("i2", "exec"),
      command("i3"),
    ),
  ).toEqual(["command_execution", "exec", "command_execution"]);
  // A run that was cut off while the script's command ran.
  expect(names(call("i0", "exec", STARTED), command("i1"))).toEqual([
    "command_execution",
  ]);
});

test.each([
  ["add", "write"],
  ["update", "edit"],
  ["delete", "edit"],
])("a change that is only %s has the kind %s", (kind, expected) => {
  const changes = [{ path: "a", kind }];
  const { toolCalls } = parseText(
    "codex",
    lines(item({ type: "file_change", changes })),
  );
  expect(toolCalls[0]?.kind).toBe(expected);
});

test("only spawn_agent starts an agent; the other collaboration tools are `other`", () => {
  const tools = [
    "spawn_agent",
    "send_input",
    "wait",
    "close_agent",
    "send_message",
    "followup_task",
    "interrupt_agent",
    "list_agents",
  ];
  const { toolCalls } = parseText(
    "codex",
    lines(...tools.map((tool) => item({ type: "collab_tool_call", tool }))),
  );
  expect(toolCalls.map(({ kind }) => kind)).toEqual([
    "subagent",
    ...tools.slice(1).map(() => "other"),
  ]);
});
