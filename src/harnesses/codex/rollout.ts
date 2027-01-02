import fs from "node:fs";
import path from "node:path";
import type { EndedProcess } from "../harness.js";
import { jsonLine, jsonLines } from "../shared.js";
import type { Event, Item } from "./stream.js";

/** A line of a rollout, the file that Codex keeps of each thread; which fields are set depends on its type. */
interface Line {
  type?: string;
  payload?: {
    type?: string;
    id?: string;
    thread_id?: string;
    parent_thread_id?: string | null;
    source?: {
      subagent?: { thread_spawn?: { agent_role?: string | null } };
    };
    /** On an `item_completed` event. */
    item?: RolloutItem;
    /** On a raw tool call, and on its output. */
    call_id?: string;
    name?: string;
    arguments?: string;
    input?: unknown;
    output?: unknown;
    /** On a `token_count` event. */
    info?: {
      total_token_usage?: { input_tokens: number; output_tokens: number };
    } | null;
  };
}

/** A completed item of a rollout: a stream item under other names. */
type RolloutItem = Omit<Item, "command" | "changes" | "tool"> & {
  command?: string[] | string;
  changes?: Record<string, { type: string }>;
  tool?: string;
  content?: { text?: string }[];
  path?: string;
  kind?: string;
  agent_thread_id?: string;
};

/** The rollout of one thread. */
interface Rollout {
  id: string;
  parent: string | null;
  role: string | null;
  lines: Line[];
}

// The items of a rollout that are no tool call; `codex exec` prints none of them as one.
const SILENT = new Set([
  "UserMessage",
  "Plan",
  "Reasoning",
  "HookPrompt",
  "FunctionCallOutput",
  "ContextCompaction",
  "EnteredReviewMode",
  "ExitedReviewMode",
]);

const TOOL_CALL = "tool_call";
const SPAWN = "spawn_agent";
const DISPATCH = "collab_tool_call";
const DONE = "item.completed";

const snake = (name: string): string =>
  name.replace(/(?<=[a-z])[A-Z]/g, (letter) => `_${letter}`).toLowerCase();

/**
 * Writes a command line for a shell, as `codex exec` prints it.
 * @param command - The words, or the line itself.
 * @returns One line, each word with a special character in single quotes.
 */
const commandLine = (command: string[] | string = ""): string =>
  typeof command === "string"
    ? command
    : command
        .map((word) =>
          /^[\w@%+=:,./-]+$/.test(word)
            ? word
            : `'${word.replaceAll("'", String.raw`'\\''`)}'`,
        )
        .join(" ");

/**
 * Turns an item of a rollout into the one that `codex exec` prints for it.
 * @param item - The completed item.
 * @returns The stream's item; null for an item that is not printed.
 */
function printed(item: RolloutItem): Item | null {
  const { id, type } = item;
  if (SILENT.has(type)) return null;
  switch (type) {
    case "AgentMessage":
      return {
        id,
        type: "agent_message",
        text: (item.content ?? []).map(({ text }) => text ?? "").join(""),
      };
    case "CommandExecution":
      return {
        ...item,
        type: "command_execution",
        command: commandLine(item.command),
      };
    case "FileChange":
      return {
        ...item,
        type: "file_change",
        changes: Object.entries(item.changes ?? {}).map(([file, change]) => ({
          path: file,
          kind: change.type,
        })),
      };
    case "ImageView":
      return {
        id,
        type: TOOL_CALL,
        tool: "view_image",
        arguments: { path: item.path },
      };
    case "CollabAgentToolCall":
      return {
        ...item,
        type: DISPATCH,
        tool: snake(item.tool ?? ""),
      };
    case "SubAgentActivity":
      return item.kind === "started" && item.agent_thread_id !== undefined
        ? {
            id,
            type: DISPATCH,
            tool: SPAWN,
            receiver_thread_ids: [item.agent_thread_id],
          }
        : null;
    default:
      return { ...item, type: snake(type) };
  }
}

/**
 * Reads the arguments of a raw tool call.
 * @param payload - The call.
 * @returns A function's arguments as JSON, or as text when they are none; a custom tool's input, under `input`.
 */
function argumentsOf(payload: NonNullable<Line["payload"]>): unknown {
  if (payload.arguments === undefined) return { input: payload.input };
  return jsonLine(payload.arguments) ?? { input: payload.arguments };
}

/**
 * Reads a raw tool call that has no item, which `codex exec` prints as a `tool_call`.
 * @param payload - What the model asked for.
 * @returns The item; a command that had not ended has the form of a running one.
 */
function rawItem(payload: NonNullable<Line["payload"]>): Item {
  const { call_id: id, name = "" } = payload;
  const given = argumentsOf(payload);
  const { cmd } = Object(given) as { cmd?: unknown };
  return name === "exec_command" && typeof cmd === "string"
    ? { id, type: "command_execution", command: cmd }
    : { id, type: TOOL_CALL, tool: name, arguments: given };
}

/**
 * Lists the ids of the raw calls of a thread.
 * @param rollout - What Codex kept of it; absent when its file is missing.
 * @returns The `call_id` of each, in order.
 */
const callIds = (rollout: Rollout | undefined): (string | undefined)[] =>
  (rollout?.lines ?? []).flatMap(({ type, payload }) =>
    type === "response_item" && payload?.type?.endsWith("_call")
      ? [payload.call_id]
      : [],
  );

/**
 * Reads what a subagent did, as `codex exec` would have printed it, had its thread been the main one.
 * @param rollout - What Codex kept of the subagent's thread.
 * @param parent - The rollout of the thread that started it, which its own may begin with a copy of.
 * @returns The events, each with the thread's id.
 */
function threadEvents(rollout: Rollout, parent: Rollout | undefined): Event[] {
  const { id: thread, role, lines } = rollout;
  const own = lines.filter(({ payload }) => payload?.thread_id === thread);
  // A call with an item is read from the item, which says more of how it ended.
  const known = new Set([
    ...own.map(({ payload }) => payload?.item?.id),
    ...callIds(parent),
  ]);
  const open = new Map<string | undefined, Item>();
  const events = lines.flatMap(({ type, payload = {} }): Event[] => {
    const { call_id: call, item } = payload;
    if (payload.type === "item_completed" && payload.thread_id === thread) {
      const shown = item ? printed(item) : null;
      return shown ? [{ type: DONE, item: shown }] : [];
    }
    if (type !== "response_item" || call === undefined || known.has(call)) {
      return [];
    }
    if (!payload.type?.endsWith("_output")) {
      const made = rawItem(payload);
      open.set(call, made);
      return [{ type: "item.started", item: made }];
    }
    const made = open.get(call);
    if (made?.type !== TOOL_CALL) return [];
    const done = { ...made, output: payload.output };
    return [{ type: DONE, item: done }];
  });
  const usage = lines
    .flatMap(({ payload }) =>
      payload?.type === "token_count"
        ? (payload.info?.total_token_usage ?? [])
        : [],
    )
    .at(-1);
  return [
    { type: "thread.started", agent_role: role } as const,
    ...events,
    ...(usage ? [{ type: "turn.completed", usage } as const] : []),
  ].map((one) => ({ ...one, thread_id: thread }));
}

/**
 * Reads the rollouts of a run.
 * @param home - The run's home.
 * @returns Thread id to its rollout; none when Codex kept no thread.
 */
function rollouts(home: string): Map<string, Rollout> {
  const dir = path.join(home, ".codex", "sessions");
  const files = fs.existsSync(dir)
    ? fs.readdirSync(dir, { recursive: true, encoding: "utf8" })
    : [];
  return new Map(
    files
      .filter((file) => file.endsWith(".jsonl"))
      .sort()
      .flatMap((file) => {
        const lines = jsonLines(
          fs.readFileSync(path.join(dir, file), "utf8"),
        ) as Line[];
        const {
          id,
          parent_thread_id: parent,
          source,
        } = lines[0]?.payload ?? {};
        if (id === undefined) return [];
        const role = source?.subagent?.thread_spawn?.agent_role ?? null;
        return [[id, { id, parent: parent ?? null, role, lines }] as const];
      }),
  );
}

/**
 * Lists the threads that the items of some events started.
 * @param events - Some events, of any thread.
 * @returns The ids of the threads, each once.
 */
const spawned = (events: Event[]): Set<string> =>
  new Set(
    events.flatMap((one) =>
      "item" in one && one.item.tool === SPAWN
        ? (one.item.receiver_thread_ids ?? [])
        : [],
    ),
  );

/**
 * Reads what `codex exec` leaves out of its stream: every subagent's thread, from the rollouts in the run's home.
 * @param run - The process that ended.
 * @returns The events that were left out. A thread whose start the stream does not show, as with Codex 0.171.0, gets
 *   the dispatch call too. A thread that the stream names and Codex did not keep is a `turn.failed` event.
 */
export function completeStream(run: EndedProcess): Event[] {
  const events = jsonLines(run.stdout) as Event[];
  const main = events.find((one) => one.type === "thread.started")?.thread_id;
  if (main === undefined) return [];
  const kept = rollouts(run.home);
  const read = (thread: string, shown: Event[]): Event[] => {
    const named = spawned(shown);
    const children = [...kept.values()].filter(
      ({ parent }) => parent === thread,
    );
    const unseen = children.filter(({ id }) => !named.has(id));
    const lost = [...named].filter((id) => !kept.has(id));
    return [
      ...unseen.map(({ id }): Event => ({
        type: DONE,
        thread_id: thread,
        item: {
          id: `spawn_${id}`,
          type: DISPATCH,
          tool: SPAWN,
          receiver_thread_ids: [id],
        },
      })),
      ...lost.map((id): Event => ({
        type: "turn.failed",
        thread_id: id,
        error: {
          message: `Codex kept no record of the subagent ${id}, so what it did is not known`,
        },
      })),
      ...children.flatMap((child) => {
        const own = threadEvents(child, kept.get(thread));
        return [...own, ...read(child.id, own)];
      }),
    ];
  };
  return read(main, events);
}
