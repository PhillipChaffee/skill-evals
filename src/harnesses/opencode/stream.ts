import {
  callPart,
  callsOf,
  numbered,
  resultPart,
  textPart,
} from "../../transcript.js";
import type { SessionPart } from "../child-sessions.js";
import { sessionTokens, weave } from "../child-sessions.js";
import type { Parsed, ToolKind, TurnState } from "../shared.js";
import { NOT_REPORTED, jsonLines } from "../shared.js";

const TASK = "task";
const KINDS: Record<string, ToolKind> = {
  bash: "shell",
  read: "read",
  write: "write",
  edit: "edit",
  patch: "edit",
  grep: "search",
  glob: "search",
  list: "search",
  webfetch: "web",
  websearch: "web",
  skill: "skill",
  [TASK]: "subagent",
};
// The editing tool that OpenCode gives a gpt- model in place of `edit` and `write`.
const PATCH = "apply_patch";

/** A tool part of a session, which the stream writes once the tool has run. */
export interface ToolPart {
  id?: string;
  tool: string;
  callID?: string;
  state?: {
    status?: string;
    input?: unknown;
    output?: string;
    error?: string;
    /** On a `task`: the session of the subagent that it started. */
    metadata?: { sessionId?: string };
    time?: { start?: number; end?: number };
  };
}

/** The events of `opencode run --format json` that the adapter reads. */
export type Event = { sessionID?: string } & (
  | { type: "step_start" }
  | {
      type: "step_finish";
      part: {
        cost?: number;
        tokens: {
          input: number;
          output: number;
          reasoning?: number;
          cache: { read: number; write: number };
        };
      };
    }
  | { type: "text"; part: { text: string } }
  | { type: "tool_use"; part: ToolPart }
  | { type: "error"; error?: { name?: string; data?: { message?: string } } }
);

/**
 * Reads a text field of a call's input.
 * @param input - What the model gave the tool.
 * @param key - Which field to read.
 * @returns Its text; null when it has none.
 */
function stringField(input: unknown, key: string): string | null {
  const value = (Object(input) as Record<string, unknown>)[key];
  return typeof value === "string" && value !== "" ? value : null;
}

/**
 * Finds the kind of a patch.
 * @param input - The call's input, whose `patchText` says what it does to each file.
 * @returns `write` for a patch that only adds files, and `edit` for any other.
 */
function patchKind(input: unknown): ToolKind {
  const patch = String(stringField(input, "patchText"));
  const adds = /^\*\*\* Add File: /m.test(patch);
  return adds && !/^\*\*\* (?:Update|Delete) File: /m.test(patch)
    ? "write"
    : "edit";
}

/**
 * Reads the subagent that a `task` part started.
 * @param part - A tool part.
 * @returns The subagent's session and type; undefined for a part that names no session.
 */
function startedBy(part: ToolPart): SessionPart["starts"] {
  const session = part.state?.metadata?.sessionId;
  if (part.tool !== TASK || !session) return undefined;
  return { session, type: stringField(part.state?.input, "subagent_type") };
}

/**
 * Reads the transcript parts of one session.
 * @param events - The events of the session, in order.
 * @param before - How many turns the sessions read before it have, so that no two sessions share a turn.
 * @returns Text parts; for each tool, one call (a `running` and a `completed` event with the same `callID` make one when the tool is the same),
 *   and, when the state holds an output or an error, its result with the duration from its start and end times, when
 *   both are numbers. The `turn` of an event counts the `step_start` events seen so far.
 */
function sessionParts(events: Event[], before: number): SessionPart[] {
  let turn = before;
  const called = new Set<string>();
  return events.flatMap((e): SessionPart[] => {
    if (e.type === "step_start") turn += 1;
    if (e.type === "text") {
      return e.part.text ? [{ event: textPart(e.part.text, { turn }) }] : [];
    }
    if (e.type !== "tool_use") return [];
    const { tool, callID: callId, state } = e.part;
    const key = `${callId ?? ""}\u0000${tool}`;
    const first = !callId || !called.has(key);
    if (callId) called.add(key);
    const starts = startedBy(e.part);
    const call = first
      ? [
          {
            event: callPart(
              KINDS,
              { name: tool, input: state?.input, callId },
              {
                turn,
                ...(tool === PATCH && { kind: patchKind(state?.input) }),
                ...(starts && {
                  dispatch: { type: starts.type, model: null, effort: null },
                }),
              },
            ),
            ...(starts && { starts }),
          },
        ]
      : [];
    const output = state?.output ?? state?.error;
    if (output === undefined) return call;
    const { start, end } = state?.time ?? {};
    return [
      ...call,
      {
        event: resultPart(callId, output, {
          isError: state?.status === "error",
          ...(typeof start === "number" &&
          typeof end === "number" &&
          end >= start
            ? { durationMs: end - start }
            : {}),
        }),
      },
    ];
  });
}

/**
 * Sorts the events of a stream by session.
 * @param events - The events, in order.
 * @param main - The id of the main session, which an event without one belongs to.
 * @returns Session id to its events, the main session first.
 */
function bySession(events: Event[], main: string): Map<string, Event[]> {
  const sessions = new Map<string, Event[]>([[main, []]]);
  for (const one of events) {
    const id = one.sessionID ?? main;
    sessions.set(id, [...(sessions.get(id) ?? []), one]);
  }
  return sessions;
}

/**
 * Counts the turns of a stream as its lines arrive: one for each `step_start`, as the transcript's `turn` does.
 * @param line - One parsed line of the stream.
 * @param state - Raises `turns`.
 */
export function countTurns(line: unknown, state: TurnState): void {
  const one = Object(line) as Event;
  // Only the main session counts: the session id of the first event that carries one. Another id is a subagent's.
  if (one.sessionID !== undefined) {
    if (state.seen.size === 0) state.seen.add(one.sessionID);
    else if (!state.seen.has(one.sessionID)) return;
  }
  if (one.type === "step_start") state.turns += 1;
}

/**
 * Reads the stream of `opencode run --format json`, with the subagents' sessions that `completeStream` put at its end.
 * @param stdout - The stream.
 * @returns The run. Its tokens, cost and tool calls are every session's; its final text is the main session's.
 */
export function parse(stdout: string): Parsed {
  const events = jsonLines(stdout) as Event[];
  const main = events.find((e) => e.sessionID)?.sessionID ?? "";
  const sessions = bySession(events, main);
  let turns = 0;
  const parts = new Map(
    [...sessions].map(([id, own]) => {
      const read = sessionParts(own, turns);
      turns += own.filter((e) => e.type === "step_start").length;
      return [id, read];
    }),
  );
  const { events: woven, agents } = weave(parts, main);
  const transcript = numbered(woven);
  const own = sessions.get(main) ?? [];
  const steps = events.flatMap((e) => (e.type === "step_finish" ? [e] : []));
  const finished = own.some((e) => e.type === "step_finish");
  const failure = events
    .flatMap((e) => (e.type === "error" ? [e.error] : []))
    .at(-1);
  const usages = new Map(
    [...sessions].map(([id, one]) => [
      id,
      one.flatMap((e) =>
        e.type === "step_finish"
          ? [
              {
                input:
                  e.part.tokens.input +
                  e.part.tokens.cache.read +
                  e.part.tokens.cache.write,
                // OpenCode counts reasoning apart from `output`, and the provider bills both as output.
                output: e.part.tokens.output + (e.part.tokens.reasoning ?? 0),
              },
            ]
          : [],
      ),
    ]),
  );
  return {
    finalText: own
      .slice(own.map((e) => e.type).lastIndexOf("step_start") + 1)
      .filter((e) => e.type === "text")
      .map((e) => e.part.text)
      .join(""),
    toolCalls: callsOf(transcript),
    transcript,
    sessionId: main || null,
    ...sessionTokens(usages, agents),
    costUsd: steps.length
      ? steps.reduce((total, step) => total + (step.part.cost ?? 0), 0)
      : null,
    loaded: NOT_REPORTED,
    error: failure
      ? failure.data?.message || failure.name || "error"
      : finished
        ? null
        : "no step_finish event",
    unfinished: !failure && !finished,
  };
}
