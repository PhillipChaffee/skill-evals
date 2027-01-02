import { GENERIC_AGENT, MAIN_AGENT, normalizeAgent } from "../agents.js";
import type { EventInput } from "../transcript.js";
import type { AgentRef, Tokens } from "./shared.js";
import { sumTokens } from "./shared.js";

/** One event of a session, and the child session that it started when it is a dispatch call. */
export interface SessionPart {
  event: EventInput;
  /** The child session's id, and the agent type it runs; null when neither the call nor the child names one. */
  starts?: { session: string; type: string | null };
}

/** The events of a run's sessions in one list, and the agent that each session is. */
export interface Woven {
  events: EventInput[];
  /** Session id to its agent, for the main session and each child that a call started. */
  agents: Map<string, AgentRef>;
}

/**
 * Puts the events of each child session after the call that started it, before that call's result.
 * @param sessions - Session id to its events, in order.
 * @param main - The id of the main session.
 * @returns Every event with its agent: a child's id is the id of its dispatch call, its type the normalized name or
 *   `general-purpose`, one level below the agent that made the call. A session that a second call resumes stays where
 *   the first call put it.
 */
export function weave(
  sessions: Map<string, SessionPart[]>,
  main: string,
): Woven {
  const agents = new Map<string, AgentRef>([[main, { ...MAIN_AGENT }]]);
  const walk = (session: string, agent: AgentRef): EventInput[] =>
    (sessions.get(session) ?? []).flatMap(({ event, starts }) => {
      const own = { ...event, agent };
      if (starts === undefined || agents.has(starts.session)) return [own];
      const child = {
        id: event.callId ?? starts.session,
        type: starts.type ? normalizeAgent(starts.type) : GENERIC_AGENT,
        parent: agent.id,
        depth: agent.depth + 1,
      };
      agents.set(starts.session, child);
      return [own, ...walk(starts.session, child)];
    });
  return { events: walk(main, { ...MAIN_AGENT }), agents };
}

/**
 * Adds up the tokens of a run's sessions.
 * @param usages - Session id to the usages that its events state.
 * @param agents - Session id to its agent, as `weave` gives it.
 * @returns The run's total and the sums by agent id; both null when the main session states no usage, because a total
 *   without it would be too low.
 */
export function sessionTokens(
  usages: Map<string, Tokens[]>,
  agents: Map<string, AgentRef>,
): { tokens: Tokens | null; agentTokens: Record<string, Tokens> | null } {
  const stated = [...agents].flatMap(([session, agent]) => {
    const sum = sumTokens(usages.get(session) ?? []);
    return sum === null ? [] : [{ id: agent.id, sum }];
  });
  if (!stated.some(({ id }) => id === MAIN_AGENT.id)) {
    return { tokens: null, agentTokens: null };
  }
  return {
    tokens: sumTokens(stated.map(({ sum }) => sum)),
    agentTokens: Object.fromEntries(stated.map(({ id, sum }) => [id, sum])),
  };
}
