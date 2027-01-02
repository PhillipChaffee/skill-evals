import { messageOf } from "../../scope.js";
import type { EndedProcess } from "../harness.js";
import { jsonLines } from "../shared.js";
import { loggedError } from "./log.js";
import type { Event, ToolPart } from "./stream.js";

/** What `opencode export` prints of a session. */
interface Exported {
  messages: {
    info: { role: string };
    parts: { id?: string; type: string; state?: { status?: string } }[];
  }[];
}

// The parts of an exported session that `opencode run` prints for the main one, and the event it prints them in.
const PRINTED: Record<string, string> = {
  "step-start": "step_start",
  "step-finish": "step_finish",
  text: "text",
  tool: "tool_use",
};

/**
 * Reads a session from OpenCode's own store.
 * @param run - The process that ended.
 * @param sessionID - Which session to read.
 * @returns What `opencode run` would have printed of it, had it been the main session.
 * @throws {Error} When OpenCode does not print it, or prints no session.
 */
async function exported(
  run: EndedProcess,
  sessionID: string,
): Promise<Event[]> {
  const session = JSON.parse(
    await run.ask(["export", "--pure", sessionID]),
  ) as Exported;
  return (
    session.messages
      .filter(({ info }) => info.role === "assistant")
      .flatMap(({ parts }) => parts)
      // A pending tool is one that the model is still writing the input of: it has not run.
      .filter(({ state }) => state?.status !== "pending")
      .flatMap((part) => {
        const type = PRINTED[part.type];
        return type === undefined ? [] : [{ type, sessionID, part } as Event];
      })
  );
}

/**
 * Lists the tool parts of some events.
 * @param events - The events, in order.
 * @returns Their tool parts.
 */
const toolParts = (events: Event[]): ToolPart[] =>
  events.flatMap((one) => (one.type === "tool_use" ? [one.part] : []));

/**
 * Finds the cause of an error event that only says to look in the log.
 * @param run - The process that ended.
 * @param events - Its stream.
 * @returns An `error` event with the error that OpenCode logged; empty when the stream says what went wrong.
 */
function causeOf(run: EndedProcess, events: Event[]): Event[] {
  const vague = events.some(
    (one) =>
      one.type === "error" &&
      one.error?.data?.message?.includes("Check server logs"),
  );
  const logged = vague ? loggedError(run.stderr) : null;
  return logged
    ? [{ type: "error", error: { data: { message: logged.error } } }]
    : [];
}

/**
 * Reads what `opencode run` leaves out of its stream: every subagent's session, and, for a process that was cut off,
 * the tools of the main session that had started and not finished. The cause of a vague error comes from its log.
 * @param run - The process that ended.
 * @returns The events that were left out, and an `error` event for a session that could not be read.
 */
export async function completeStream(run: EndedProcess): Promise<Event[]> {
  const events = jsonLines(run.stdout) as Event[];
  const main = events.find((one) => one.sessionID)?.sessionID;
  // A run that OpenCode itself reports as failed is not scored, so what its agents did is not needed.
  if (events.some((one) => one.type === "error")) return causeOf(run, events);
  const added: Event[] = [];
  const read = new Set<string>();
  const add = async (sessionID: string, skip: Set<unknown>): Promise<void> => {
    try {
      const all = await exported(run, sessionID);
      added.push(
        ...all.filter(
          (one) =>
            skip.size === 0 ||
            (one.type === "tool_use" && !skip.has(one.part.id)),
        ),
      );
    } catch (error) {
      const message = `could not read the session ${sessionID} from OpenCode, so what its agent did is not known: ${messageOf(error)}`;
      added.push({ type: "error", sessionID, error: { data: { message } } });
    }
  };
  if (main !== undefined && run.cut) {
    await add(main, new Set(["", ...toolParts(events).map(({ id }) => id)]));
  }
  for (;;) {
    const next = toolParts([...events, ...added])
      .map((part) => part.state?.metadata?.sessionId)
      .find((id) => id !== undefined && !read.has(id));
    if (next === undefined) return added;
    read.add(next);
    await add(next, new Set());
  }
}
