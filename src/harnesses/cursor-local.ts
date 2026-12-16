import path from "node:path";
import { isObject } from "../scope.js";
import type { cursorServers } from "./cursor-mcp.js";

type JsonlStore = {
  agents: {
    get(input: {
      agentId: string;
    }): Promise<{ latestCheckpoint?: unknown } | null>;
  };
};
type AgentOptions = {
  apiKey: string;
  model: { id: string };
  tools: string[];
  mcpServers?: ReturnType<typeof cursorServers>;
  local: {
    cwd: string;
    store: JsonlStore;
    settingSources: ["user", "project"] | ["user"] | [];
    loadParentRules: false;
    enableAgentRetries: false;
    subagentInherit: Record<string, never>;
  };
};
type Run = { wait(): Promise<unknown> };
export type LocalAgent = {
  agentId: string;
  send(
    prompt: string,
    options: {
      onDelta: (delta: { update: unknown }) => void;
      limits?: { maxSteps: number };
    },
  ): Promise<Run>;
  summarize(): Promise<Run & { stream(): AsyncIterable<unknown> }>;
  close(): void;
  [Symbol.asyncDispose](): Promise<void>;
};
export type CursorSdk = Record<string, unknown> & {
  Agent: {
    create(options: AgentOptions): Promise<LocalAgent>;
    resume(id: string, options: AgentOptions): Promise<LocalAgent>;
  };
  JsonlLocalAgentStore: new (rootDir: string) => JsonlStore;
};

const TOOLS = ["read", "edit", "delete", "grep", "glob", "ls", "shell", "task"];

/**
 * Narrows the pinned SDK at the dynamic import boundary.
 * @param value - The module namespace from the optional peer.
 * @returns The local agent surface the worker calls, if exposed.
 */
export function loadedSdk(value: unknown): CursorSdk | undefined {
  if (!isObject(value)) return undefined;
  const { Agent, JsonlLocalAgentStore } = value;
  if (
    (typeof Agent === "function" || isObject(Agent)) &&
    "create" in Agent &&
    typeof Agent["create"] === "function" &&
    "resume" in Agent &&
    typeof Agent["resume"] === "function" &&
    typeof JsonlLocalAgentStore === "function"
  )
    return value as CursorSdk;
  return undefined;
}

/**
 * Opens a local conversation in the attempt's store; a missing checkpoint never falls back to creation.
 * @param sdk - The pinned SDK that implements the local agent.
 * @param input - The settings for this process.
 * @param input.model - The caller's exact model ID.
 * @param input.apiKey - The credential removed from the environment.
 * @param input.tmp - The attempt's private temporary directory.
 * @param input.sessionId - The validated local ID to resume, or null to create.
 * @param input.compact - Whether to disable settings discovery for a summary-only process.
 * @param input.noTools - Whether this is a fresh judge, with no tool or settings access.
 * @param input.projectRules - Whether the run installed rules into this workspace.
 * @param mcpServers - Only this prompt's registered stdio servers, if any.
 * @returns The agent owned by this worker; null if a named conversation was not saved.
 */
export async function openLocalAgent(
  sdk: CursorSdk,
  input: {
    model: string;
    apiKey: string;
    tmp: string;
    sessionId: string | null;
    compact: boolean;
    noTools: boolean;
    projectRules: boolean;
  },
  mcpServers: ReturnType<typeof cursorServers>,
): Promise<LocalAgent | null> {
  const { apiKey, model, tmp, sessionId, compact, noTools, projectRules } =
    input;
  const store = new sdk.JsonlLocalAgentStore(path.join(tmp, "sessions"));
  const hasMcp = !noTools && Object.keys(mcpServers).length > 0;
  const options: AgentOptions = {
    apiKey,
    model: { id: model },
    tools: noTools ? [] : hasMcp ? [...TOOLS, "mcp"] : [...TOOLS],
    ...(hasMcp && { mcpServers }),
    local: {
      cwd: process.cwd(),
      settingSources:
        compact || noTools ? [] : projectRules ? ["user", "project"] : ["user"],
      loadParentRules: false,
      enableAgentRetries: false,
      subagentInherit: {},
      store,
    },
  };
  if (sessionId === null) return sdk.Agent.create(options);
  const row = await store.agents.get({ agentId: sessionId });
  return row?.latestCheckpoint ? sdk.Agent.resume(sessionId, options) : null;
}

/**
 * Runs one operation and waits for the lease to be released before reporting success.
 * @param agent - The local SDK agent owned by this worker.
 * @param use - The operation to perform before closing the agent.
 * @returns The operation's outcome.
 */
export async function usingAgent<T>(
  agent: LocalAgent,
  use: () => Promise<T>,
): Promise<T> {
  try {
    return await use();
  } finally {
    try {
      // SDK 1.6.0's close() starts releasing the lease without awaiting it.
      await agent[Symbol.asyncDispose]();
    } finally {
      agent.close();
    }
  }
}
