import {
  callPart,
  callsOf,
  numbered,
  resultPart,
  textPart,
} from "../../transcript.js";
import type { SessionPart } from "../child-sessions.js";
import { sessionTokens, weave } from "../child-sessions.js";
import type { Parsed, ToolKind } from "../shared.js";
import { NOT_REPORTED, jsonLines } from "../shared.js";

/** A thread item of `codex exec --json`; which fields are set depends on its type. */
export interface Item {
  type: string;
  id?: string | undefined;
  text?: string | undefined;
  command?: unknown;
  aggregated_output?: string;
  exit_code?: number | null;
  status?: string;
  result?: { content?: unknown } | null;
  error?: { message?: string } | null;
  changes?: unknown;
  server?: unknown;
  tool?: unknown;
  arguments?: unknown;
  /** What a tool of a `tool_call` item returned; only a subagent's rollout has it. */
  output?: unknown;
  prompt?: unknown;
  query?: unknown;
  /** On a `collab_tool_call`: the threads it is about; on `spawn_agent`, the one it started. */
  receiver_thread_ids?: string[];
}

/**
 * The events of `codex exec --json` that the adapter reads. Codex prints the main thread's only, without a
 * `thread_id`; `completeStream` adds each subagent's in the same form, with its own.
 */
export type Event = { thread_id?: string | undefined } & (
  | { type: "thread.started"; agent_role?: string | null }
  | { type: "item.started"; item: Item }
  | { type: "item.completed"; item: Item }
  | {
      type: "turn.completed";
      usage: { input_tokens: number; output_tokens: number };
    }
  | { type: "turn.failed"; error?: { message?: string } }
);

const COMMAND = "command_execution";
const MESSAGE = "agent_message";
const TOOL_CALL = "tool_call";
const CHANGE = "file_change";
const DISPATCH = "collab_tool_call";
const SPAWN = "spawn_agent";
// Code Mode's tool that runs a script, which calls the other tools.
const SCRIPT = "exec";
// The items that are no tool call. Any other type is one, so that a tool the adapter does not know is still recorded.
const NOT_TOOLS = new Set([
  MESSAGE,
  "reasoning",
  "todo_list",
  "error",
  "function_call_output",
  "hook_prompt",
  "sub_agent_activity",
]);
// The part of a tool item that is the call's input (never its output).
const INPUTS: Record<string, (item: Item) => unknown> = {
  [COMMAND]: (item) => ({ command: item.command }),
  [CHANGE]: (item) => ({ changes: item.changes }),
  mcp_tool_call: (item) => ({
    server: item.server,
    tool: item.tool,
    arguments: item.arguments,
  }),
  [DISPATCH]: (item) => ({ tool: item.tool, prompt: item.prompt }),
  web_search: (item) => ({ query: item.query }),
  [TOOL_CALL]: (item) => item.arguments ?? {},
};
const KINDS: Record<string, ToolKind> = {
  [COMMAND]: "shell",
  web_search: "web",
};
// The tools that a `tool_call` item names, which Codex prints for an attempt that has no item of its own: a command
// that could not start, a patch that did not apply.
const TOOLS: Record<string, ToolKind> = {
  exec_command: "shell",
  shell: "shell",
  shell_command: "shell",
  local_shell: "shell",
  apply_patch: "edit",
  view_image: "read",
};

/**
 * Finds the kind of a tool item whose type or tool does not decide it.
 * @param item - A started or completed tool item.
 * @returns `write` for a change that only adds files and `edit` for any other; of the collaboration tools only
 *   `spawn_agent` starts an agent; null for an item that the tables decide.
 */
function kindOf(item: Item): ToolKind | null {
  const { type, tool, changes } = item;
  if (type === DISPATCH) return tool === SPAWN ? "subagent" : "other";
  if (type !== CHANGE) return null;
  const all = Array.isArray(changes) ? (changes as { kind?: unknown }[]) : [];
  return all.length > 0 && all.every(({ kind }) => kind === "add")
    ? "write"
    : "edit";
}

/**
 * Reads the input of a tool item.
 * @param item - A started or completed tool item.
 * @returns The call's input; for a type that the adapter does not know, all its fields but the id and the status.
 */
function inputOf(item: Item): unknown {
  if (Object.hasOwn(INPUTS, item.type)) return INPUTS[item.type]?.(item);
  return Object.fromEntries(
    Object.entries(item).filter(
      ([key]) => !["id", "type", "status"].includes(key),
    ),
  );
}

/**
 * Reads what a tool item reports back.
 * @param item - A completed thread item that is a tool call.
 * @returns Its output and whether it failed; null when the item carries no result. A command's result is its
 *   aggregated output. An MCP call's is its `result.content`, or its `error.message`. A `tool_call` of a subagent has
 *   its `output`, and does not say whether it failed. No other item type has one, so none is made up for them. An item
 *   fails when its status is `failed`, it has an `error`, or its exit code is not 0.
 */
function resultOf(item: Item): { output: unknown; isError?: boolean } | null {
  if (item.type === TOOL_CALL) {
    return item.output === undefined ? null : { output: item.output };
  }
  const output =
    item.type === COMMAND
      ? item.aggregated_output
      : item.type === "mcp_tool_call"
        ? (item.error?.message ?? item.result?.content ?? item.result)
        : undefined;
  if (output === undefined || output === null) return null;
  const exit = item.exit_code ?? 0;
  const isError = item.status === "failed" || Boolean(item.error) || exit !== 0;
  return { output, isError };
}

/**
 * Finds the Code Mode scripts whose tool calls the thread shows as items of their own.
 * @param events - The events of one thread, in order.
 * @returns The ids of the `exec` items that another tool item starts or completes inside. Such a script is not a call
 *   of its own: every command under Code Mode would else count twice. A script with no item inside stays a call.
 */
function wrappers(events: Event[]): Set<string> {
  const open = new Set<string>();
  const used = new Set<string>();
  for (const one of events) {
    if (!("item" in one) || NOT_TOOLS.has(one.item.type)) continue;
    const { type, tool, id = "" } = one.item;
    if (type !== TOOL_CALL || tool !== SCRIPT) {
      for (const script of open) used.add(script);
    } else if (one.type === "item.started") open.add(id);
    else open.delete(id);
  }
  return used;
}

/**
 * Reads the transcript parts of one thread.
 * @param events - The events of the thread, in order.
 * @param roleOf - Names the agent type of a thread; null when it has none.
 * @returns A tool item is a call where it started, or where it completed when no start was seen, and a result only
 *   where the completed item carries one, so a command that started and never completed is a call with no result. An
 *   `agent_message` is text.
 */
function threadParts(
  events: Event[],
  roleOf: (thread: string) => string | null,
): SessionPart[] {
  const called = new Set<string>();
  const scripts = wrappers(events);
  return events.flatMap((e): SessionPart[] => {
    if (!("item" in e)) return [];
    const { item } = e;
    const done = e.type === "item.completed";
    if (done && item.type === MESSAGE) {
      return item.text ? [{ event: textPart(item.text) }] : [];
    }
    const { id: callId, type } = item;
    // A start without an id could never be matched to its completion, so only the completion counts.
    if (NOT_TOOLS.has(type) || (!done && !callId)) return [];
    if (callId && scripts.has(callId)) return [];
    const first = !callId || !called.has(callId);
    if (callId) called.add(callId);
    const answer = done ? resultOf(item) : null;
    return [
      ...(first ? [callOf(item, roleOf)] : []),
      ...(answer
        ? [
            {
              event: resultPart(callId, answer.output as string, {
                ...(answer.isError !== undefined && {
                  isError: answer.isError,
                }),
              }),
            },
          ]
        : []),
    ];
  });
}

/**
 * States the call of a tool item.
 * @param item - A started or completed tool item.
 * @param roleOf - Names the agent type of a thread; null when it has none.
 * @returns The call, with the thread that it started when it is a dispatch. It is named after its item type, and a
 *   `tool_call` after its tool.
 */
function callOf(
  item: Item,
  roleOf: (thread: string) => string | null,
): SessionPart {
  const named = item.type === TOOL_CALL;
  const name = named ? String(item.tool) : item.type;
  const kind = kindOf(item);
  const session = item.receiver_thread_ids?.[0];
  const starts =
    kind === "subagent" && session !== undefined
      ? { session, type: roleOf(session) }
      : undefined;
  return {
    event: callPart(
      named ? TOOLS : KINDS,
      { name, input: inputOf(item), callId: item.id },
      {
        ...(kind && { kind }),
        ...(starts && {
          dispatch: { type: starts.type, model: null, effort: null },
        }),
      },
    ),
    ...(starts && { starts }),
  };
}

/**
 * Reads the stream of `codex exec --json`, with the subagents' threads that `completeStream` put at its end.
 * @param stdout - The stream.
 * @returns The run. Its tokens and tool calls are every thread's; its final text and its ending are the main thread's.
 */
export function parse(stdout: string): Parsed {
  const events = jsonLines(stdout) as Event[];
  const started = events.filter((e) => e.type === "thread.started");
  const main = started[0]?.thread_id ?? "";
  const threads = new Map<string, Event[]>([[main, []]]);
  for (const one of events) {
    const id = one.thread_id ?? main;
    threads.set(id, [...(threads.get(id) ?? []), one]);
  }
  const roleOf = (thread: string): string | null =>
    started.find((e) => e.thread_id === thread)?.agent_role ?? null;
  const { events: woven, agents } = weave(
    new Map([...threads].map(([id, own]) => [id, threadParts(own, roleOf)])),
    main,
  );
  const transcript = numbered(woven);
  const own = threads.get(main) ?? [];
  const failed = events.find((e) => e.type === "turn.failed");
  const unfinished = !own.some((e) => e.type === "turn.completed");
  const usages = new Map(
    [...threads].map(([id, one]) => [
      id,
      one.flatMap((e) =>
        e.type === "turn.completed"
          ? [{ input: e.usage.input_tokens, output: e.usage.output_tokens }]
          : [],
      ),
    ]),
  );
  return {
    finalText:
      own
        .flatMap((e) => (e.type === "item.completed" ? [e.item] : []))
        .filter((item) => item.type === MESSAGE)
        .at(-1)?.text ?? "",
    toolCalls: callsOf(transcript),
    transcript,
    sessionId: main || null,
    ...sessionTokens(usages, agents),
    costUsd: null,
    loaded: NOT_REPORTED,
    error: failed
      ? failed.error?.message || "turn failed"
      : unfinished
        ? "no turn.completed event"
        : null,
    unfinished: !failed && unfinished,
  };
}
