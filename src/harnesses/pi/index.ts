import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { EventInput } from "../../transcript.js";
import {
  callPart,
  callsOf,
  numbered,
  resultPart,
  textPart,
} from "../../transcript.js";
import type { Harness, ToolKind, TurnState } from "../shared.js";
import {
  NOT_REPORTED,
  ANTHROPIC_ENV,
  OPENAI_ENV,
  jsonLines,
  joinText,
  opt,
  placeSkills,
  pluginDir,
  sumTokens,
  stringArg,
} from "../shared.js";
import { looksRateLimited } from "../rate-limit.js";

const KINDS: Record<string, ToolKind> = {
  bash: "shell",
  read: "read",
  write: "write",
  edit: "edit",
  grep: "search",
  find: "search",
  ls: "search",
};
const FAILED = new Set(["error", "aborted"]);

/** The message of a finished turn. */
interface Message {
  role?: string;
  content?: { type: string; text?: string }[];
  usage?: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    cost?: { total?: number };
  };
  stopReason: string;
  errorMessage?: string;
  provider?: string;
  model?: string;
}

/** The events of `pi --mode json` that the adapter reads. */
type Event =
  | { type: "session"; id?: string }
  | { type: "turn_start" }
  | { type: "turn_end"; message?: Message }
  | { type: "message_end"; message?: Message }
  | {
      type: "tool_execution_start";
      toolCallId?: string;
      toolName: string;
      args: unknown;
    }
  | {
      type: "tool_execution_end";
      toolCallId?: string;
      isError?: boolean;
      result?: { content?: unknown };
    };

/**
 * Reads the transcript parts of a stream.
 * @param events - The events of the stream, in order.
 * @returns A call for each `tool_execution_start`, a result for each `tool_execution_end` (with an `output` only when
 *   the event has a `result`), and the text of each assistant `message_end`, where that event sits, which is before
 *   the tool events of its message. The `turn` of an event is the number of `turn_end` events seen before it, so the
 *   calls before the first `turn_end` are in turn 0.
 */
function transcriptParts(events: Event[]): EventInput[] {
  let ended = 0;
  let seen = false;
  return events.flatMap((e): EventInput[] => {
    if (e.type === "tool_execution_start") {
      const { toolName: name, args: input, toolCallId: callId } = e;
      return [callPart(KINDS, { name, input, callId }, { turn: ended })];
    }
    if (e.type === "tool_execution_end") {
      const output = e.result ? joinText(e.result.content) : undefined;
      return [
        resultPart(e.toolCallId, output, { isError: e.isError === true }),
      ];
    }
    if (e.type !== "message_end" && e.type !== "turn_end") return [];
    if (e.message?.role !== "assistant") {
      if (e.type === "turn_end") ended += 1;
      return [];
    }
    const text = joinText(e.message.content);
    // A turn_end repeats its message, so it adds text only when no message_end of the turn was seen (an older CLI).
    const repeats = e.type === "turn_end" && seen;
    seen = e.type === "message_end";
    const turn = ended;
    if (e.type === "turn_end") ended += 1;
    return text && !repeats ? [textPart(text, { turn })] : [];
  });
}

/**
 * Counts the turns of a stream as its lines arrive: one for each `turn_start`. Pi has no subagents.
 * @param line - One parsed line of the stream.
 * @param state - Raises `turns`.
 */
function countTurns(line: unknown, state: TurnState): void {
  if ((Object(line) as Event).type === "turn_start") state.turns += 1;
}

/**
 * Makes the settings of a run. Pi's own retries are off: it counts each one as a turn, and `--retries` is the one place
 * that decides how often a run is tried.
 * @returns The settings, with the default provider and model of the user's own.
 */
function settings(): object {
  const file = path.join(os.homedir(), ".pi", "agent", "settings.json");
  const own = fs.existsSync(file)
    ? (JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>)
    : {};
  return {
    defaultProvider: own["defaultProvider"],
    defaultModel: own["defaultModel"],
    retry: { enabled: false },
  };
}

// The revision of the command line this adapter builds; raise it when a change to the arguments changes what a run does.
const ARGV_REVISION = 2;

const pi: Harness = {
  id: "pi",
  bin: "pi",
  // Pi's read tool takes `path` (seen in test/fixtures/pi.stream.jsonl).
  pathOf: (call) => stringArg(call, ["path"]),
  authFiles: [".pi/agent/auth.json", ".pi/agent/models.json"],
  authEnv: [...ANTHROPIC_ENV, ...OPENAI_ENV],
  capabilities: new Set([
    "toolOutputs",
    "assistantText",
    "turnGrouping",
    // The runner writes the history as a block in front of the first prompt, so every adapter has it.
    "history",
  ]),
  argvRevision: ARGV_REVISION,
  status: "limited",
  reportsCost: true,
  noTools: true,
  isRateLimit: looksRateLimited,
  isolationGap:
    "It is always started with discovery switched off (`-ne -ns -np`), whatever the flag says, and that stays its default. It reports nothing it loaded, so it cannot run `--isolated` until an adapter can prove what it loaded.",

  invocation({ subject, home, prompt, model, noTools }) {
    const agentDir = path.join(home, ".pi", "agent");
    const skills = placeSkills(subject, path.join(agentDir, "skills"));
    fs.mkdirSync(agentDir, { recursive: true });
    fs.writeFileSync(
      path.join(agentDir, "settings.json"),
      JSON.stringify(settings()),
    );
    return {
      placed: skills,
      args: [
        "-p",
        "--mode",
        "json",
        "--no-session",
        // -ne, -ns and -np switch off discovery, so what -e and --skill name is all that loads.
        "-ne",
        "-ns",
        "-np",
        ...opt("-e", pluginDir(subject)),
        ...Object.values(skills).flatMap((dir) => ["--skill", dir]),
        ...opt("--model", model),
        ...(noTools === true ? ["--no-tools"] : []),
      ],
      // Pi has no `--` separator and reads a leading `-` or `@` in a message argument as a flag or a file.
      stdin: prompt,
      env: { PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1" },
    };
  },

  countTurns,

  parse(stdout) {
    const events = jsonLines(stdout) as Event[];
    const turns = events
      .filter((e) => e.type === "turn_end")
      .flatMap((e) => (e.message?.role === "assistant" ? [e.message] : []));
    const transcript = numbered(transcriptParts(events));
    const last = turns.at(-1);
    const usages = turns.flatMap((message) => message.usage ?? []);
    const failure =
      last && FAILED.has(last.stopReason)
        ? last.errorMessage || last.stopReason
        : null;
    return {
      finalText: (last?.content ?? [])
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join(""),
      toolCalls: callsOf(transcript),
      transcript,
      sessionId: events.find((e) => e.type === "session")?.id ?? null,
      tokens: sumTokens(
        usages.map((u) => ({
          input: u.input + u.cacheRead + u.cacheWrite,
          output: u.output,
        })),
      ),
      costUsd: usages.length
        ? usages.reduce((total, u) => total + (u.cost?.total ?? 0), 0)
        : null,
      loaded: NOT_REPORTED,
      model: last?.model
        ? [last.provider, last.model].filter(Boolean).join("/")
        : null,
      error: last ? failure : "no turn_end event",
      unfinished: !last,
    };
  },
};

export default pi;
