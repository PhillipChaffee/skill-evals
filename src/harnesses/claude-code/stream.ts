import { GENERIC_AGENT, MAIN_AGENT, normalizeAgent } from "../../agents.js";
import { mcpToolOf } from "./mcp.js";
import type { EventInput } from "../../transcript.js";
import {
  callPart,
  hookPart,
  lifecyclePart,
  resultPart,
  textPart,
} from "../../transcript.js";
import type {
  AgentRef,
  AgentTokens,
  Dispatch,
  ToolKind,
  TurnState,
} from "../shared.js";
import { joinText } from "../shared.js";
import { hookOfClaude } from "./hooks.js";

/** A content block of an `assistant` or `user` event; which fields are set depends on its type. */
interface Block {
  type: string;
  id?: string;
  name?: string;
  input?: unknown;
  text?: string;
  tool_use_id?: string;
  content?: unknown;
  is_error?: boolean;
}

/** The token counts of one assistant message. */
interface MessageUsage {
  input_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

/** The events of the stream that carry a message. */
export interface MessageEvent {
  type: string;
  /** On a `system` event: what kind; `compact_boundary` is the end of a compaction. */
  subtype?: string;
  /** On a `system` event of subtype `hook_response`: the hook's event, output, exit code and outcome. */
  hook_event?: string;
  stdout?: string;
  output?: string;
  exit_code?: number;
  outcome?: string;
  session_id?: string;
  /** On a `result` event: the tool calls that a hook or a permission rule stopped. */
  permission_denials?: { tool_name?: string; tool_use_id?: string }[];
  /** The id of the dispatching call, on an event that a subagent produced; null on the main thread's. */
  parent_tool_use_id?: string | null;
  message?: {
    id?: string;
    model?: string;
    content?: Block[] | string;
    usage?: MessageUsage;
  };
}

/**
 * Names the agent that a dispatch starts.
 * @param call - The dispatching call.
 * @param call.id - The id of the call, which becomes the agent's id.
 * @param call.input - The call's input; its `subagent_type` is the agent's type.
 * @param dispatcher - The agent that made the call.
 * @returns The agent: its type normalized, one level below the dispatcher.
 */
function agentOf(
  call: { id: string; input: unknown },
  dispatcher: AgentRef,
): AgentRef {
  const { subagent_type: named } = Object(call.input) as Record<
    string,
    unknown
  >;
  return {
    id: call.id,
    type:
      typeof named === "string" && named !== ""
        ? normalizeAgent(named)
        : GENERIC_AGENT,
    parent: dispatcher.id,
    depth: dispatcher.depth + 1,
  };
}

/**
 * Reads what a dispatch call chose for its agent.
 * @param input - The call's input; its `subagent_type`, `model` and `effort` are read where they are non-empty text.
 * @returns The dispatch, with null for each choice the input does not show.
 */
function dispatchOf(input: unknown): Dispatch {
  const given = Object(input) as Record<string, unknown>;
  const text = (key: string): string | null => {
    const value = given[key];
    return typeof value === "string" && value !== "" ? value : null;
  };
  return {
    type: text("subagent_type"),
    model: text("model"),
    effort: text("effort"),
  };
}

/**
 * Gives an MCP tool call its neutral kind and name.
 * @param part - The part of a tool call.
 * @param native - The tool's own name.
 * @returns The part as it is, unless the name is `mcp__<server>__<tool>`: then its kind is `mcp` and its name is
 *   `<server>.<tool>`.
 */
function mcpPart(part: EventInput, native: string): EventInput {
  const split = mcpToolOf(native);
  return split
    ? {
        ...part,
        kind: "mcp",
        name: `${split.server}.${split.tool}`,
        native,
      }
    : part;
}

/**
 * Adds the dispatch to the part of a dispatch call.
 * @param part - The part of a tool call.
 * @param input - The call's input.
 * @returns The part, with `dispatch` when it is a `subagent` call.
 */
const withDispatch = (part: EventInput, input: unknown): EventInput =>
  part.kind === "subagent" ? { ...part, dispatch: dispatchOf(input) } : part;

/**
 * Finds the agent that an event belongs to.
 * @param parent - The event's `parent_tool_use_id`.
 * @param agents - The agents that earlier dispatch calls started, by the id of the call.
 * @returns The main thread for no parent; the agent that the call of that id started; an agent of type `unknown` one
 *   level below the main thread for an id no earlier call started.
 */
function ownerOf(
  parent: string | null | undefined,
  agents: Map<string, AgentRef>,
): AgentRef {
  if (!parent) return MAIN_AGENT;
  return (
    agents.get(parent) ?? {
      id: parent,
      type: "unknown",
      parent: MAIN_AGENT.id,
      depth: 1,
    }
  );
}

/**
 * Reads what a tool result holds.
 * @param content - A string, or a list of blocks of which the text ones count.
 * @returns The text; empty for a result with none.
 */
function resultText(content: unknown): string {
  return typeof content === "string" ? content : joinText(content);
}

/**
 * Recognizes Claude Code's notices that a tool reply was saved to a file.
 * @param output - The decoded tool result, when reported.
 * @returns True when the stream carries a reference instead of the full reply.
 */
const persistedResult = (output: string | undefined): boolean =>
  output !== undefined &&
  /[/\\]tool-results[/\\]/.test(output) &&
  ((output.startsWith("<persisted-output>") &&
    output.includes("Full output saved to:") &&
    output.trimEnd().endsWith("</persisted-output>")) ||
    /^Error: result(?: \([^)\n]+\))? exceeds maximum allowed tokens\. Output has been saved to /.test(
      output,
    ));

/** A tool call that the stream showed: who made it, and the harness's name of an MCP tool. */
interface Made {
  agent: AgentRef;
  mcp: string | null;
}

/**
 * Reads what a tool answered. Claude Code puts a notice of its own in the place of an MCP reply that has no text.
 * @param block - The `tool_result` block.
 * @param made - The call that it answers.
 * @returns The text; empty for such a notice, and undefined for a block that states no content.
 */
function outputOf(block: Block, made: Made | undefined): string | undefined {
  if (block.content === undefined) return undefined;
  const output = resultText(block.content);
  const silent = block.is_error
    ? "Command failed with no output"
    : `(${String(made?.mcp)} completed with no output)`;
  return made?.mcp && output === silent ? "" : output;
}

/**
 * Reads the tool results of a `user` event.
 * @param one - The event.
 * @param agent - The agent of the event, for a result whose call is not known.
 * @param seen - What the stream shows besides.
 * @param seen.made - The calls so far, by id.
 * @param seen.refused - The ids of the calls that never reached their tool.
 * @returns One part for each `tool_result` block, with its text, its agent and whether the harness marked it failed.
 */
function resultsOf(
  one: MessageEvent,
  agent: AgentRef,
  seen: { made: Map<string, Made>; refused: Set<string | undefined> },
): EventInput[] {
  return blocksOf(one)
    .filter((block) => block.type === "tool_result")
    .map((block) => {
      const made = seen.made.get(block.tool_use_id ?? "");
      const output = outputOf(block, made);
      return resultPart(block.tool_use_id, output, {
        // A result with no parent id belongs to the agent that made its call, which is the main thread for a dispatch's.
        agent: one.parent_tool_use_id ? agent : (made?.agent ?? agent),
        ...(block.is_error === undefined ? {} : { isError: block.is_error }),
        ...(seen.refused.has(block.tool_use_id) && { refused: true }),
        ...(persistedResult(output) && { truncated: true }),
      });
    });
}

/**
 * Lists the content blocks of an event.
 * @param one - The event.
 * @returns Its blocks; none for an event whose message is a plain text, or that has no message.
 */
const blocksOf = (one: MessageEvent): Block[] =>
  Array.isArray(one.message?.content) ? one.message.content : [];

/**
 * Reads the text, tool calls and tool results of a stream, with the assistant turn of each.
 * @param events - The events of the stream, in order.
 * @param kinds - The adapter's table of native tool name to kind.
 * @returns The parts of the transcript, a subagent's included, each with its agent: an event whose
 *   `parent_tool_use_id` is set belongs to the agent that the call of that id started, and an id that no earlier call
 *   started gives an agent of type `unknown` one level below the main thread. A dispatch call and its result belong to
 *   the dispatcher. A turn is one assistant message: the counter, from 1,
 *   moves on at each `message.id` it has not seen, so the blocks of one message share a turn even when the stream splits
 *   them over several events. An assistant event without an id is a turn of its own. A tool result takes the turn of its call, in `numbered`.
 */
export function transcriptParts(
  events: MessageEvent[],
  kinds: Record<string, ToolKind>,
): EventInput[] {
  const turns = new Map<string, number>();
  const agents = new Map<string, AgentRef>();
  const made = new Map<string, Made>();
  const refused = new Set(
    events.flatMap((one) =>
      (one.permission_denials ?? []).map(({ tool_use_id: id }) => id),
    ),
  );
  let turn = 0;
  return events.flatMap((one): EventInput[] => {
    const agent = ownerOf(one.parent_tool_use_id, agents);
    // Claude Code writes `compact_boundary` where a compaction ended.
    if (one.type === "system" && one.subtype === "compact_boundary") {
      return [lifecyclePart("compact")];
    }
    // `--include-hook-events` makes the stream state each hook's lifecycle; its response is the hook that ran.
    if (one.type === "system" && one.subtype === "hook_response") {
      return [hookPart(hookOfClaude(one))];
    }
    if (one.type === "user") return resultsOf(one, agent, { made, refused });
    if (one.type !== "assistant") return [];
    const id = one.message?.id;
    const known = id === undefined ? undefined : turns.get(id);
    const current = known ?? ++turn;
    if (id !== undefined) turns.set(id, current);
    return blocksOf(one).flatMap((block): EventInput[] => {
      if (block.type === "tool_use") {
        const { id: callId, name = "", input } = block;
        const part = mcpPart(
          callPart(kinds, { name, input, callId }, { turn: current, agent }),
          name,
        );
        if (callId !== undefined) {
          made.set(callId, { agent, mcp: part.native ?? null });
        }
        if (part.kind === "subagent" && callId !== undefined) {
          agents.set(callId, agentOf({ id: callId, input }, agent));
        }
        return [withDispatch(part, input)];
      }
      return block.type === "text" && block.text
        ? [textPart(block.text, { turn: current, agent })]
        : [];
    });
  });
}

/**
 * Counts the main-thread turns of a stream as its lines arrive: one for each assistant message id not seen before, and
 * one for each assistant event with no id. An event of a subagent (it has a `parent_tool_use_id`) never counts.
 * @param line - One parsed line of the stream.
 * @param state - Raises `turns`; remembers the message ids in `seen`.
 */
export function countTurns(line: unknown, state: TurnState): void {
  const one = Object(line) as MessageEvent;
  if (one.type !== "assistant" || one.parent_tool_use_id) return;
  const id = one.message?.id;
  if (id !== undefined) {
    if (state.seen.has(id)) return;
    state.seen.add(id);
  }
  state.turns += 1;
}

/**
 * Adds up the input of each assistant message by the agent that produced it. The output count beside it is the one from
 * the start of the message, far below what the message came to.
 * @param events - The events of the stream, in order.
 * @returns Agent id (`main`, or the id of the dispatch call) to its input tokens, counting cached tokens as the run's
 *   total does. A message that the stream states in several events counts once, at its last statement. Null when no
 *   assistant message carries usage.
 */
export function agentTokens(
  events: MessageEvent[],
): Record<string, AgentTokens> | null {
  const stated = new Map<string, { agent: string; usage: MessageUsage }>();
  events.forEach((one, position) => {
    const usage = one.message?.usage;
    if (one.type !== "assistant" || !usage) return;
    stated.set(one.message?.id ?? `event ${String(position)}`, {
      agent: one.parent_tool_use_id || MAIN_AGENT.id,
      usage,
    });
  });
  if (stated.size === 0) return null;
  const totals: Record<string, AgentTokens> = {};
  for (const { agent, usage } of stated.values()) {
    const total = (totals[agent] ??= { input: 0 });
    total.input +=
      (usage.input_tokens ?? 0) +
      (usage.cache_read_input_tokens ?? 0) +
      (usage.cache_creation_input_tokens ?? 0);
  }
  return totals;
}

/**
 * Finds the model that answered. It can differ from the one the session started with, which a fallback replaces.
 * @param events - The events of the stream, in order.
 * @param started - The model that the init event names.
 * @returns The model of the main agent's last message; without one, `started`.
 */
export function modelOf(
  events: MessageEvent[],
  started: string | undefined,
): string | null {
  const answered = [...events].reverse().find(
    ({ message, parent_tool_use_id: parent }) =>
      // A message that the CLI wrote itself, such as an error, names the model `<synthetic>`.
      !parent && message?.model && !message.model.startsWith("<"),
  );
  return answered?.message?.model ?? started ?? null;
}
