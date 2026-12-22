import path from "node:path";
import type { StdioMcpServers } from "../../mcp/stdio.js";
import { isObject } from "../../scope.js";
import type { CursorRequest } from "./protocol.js";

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
  mcpServers?: StdioMcpServers;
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
type ErrorConstructor = new (...args: never[]) => unknown;
export type CursorSdk = {
  Agent: {
    create(options: AgentOptions): Promise<LocalAgent>;
    resume(id: string, options: AgentOptions): Promise<LocalAgent>;
  };
  JsonlLocalAgentStore: new (rootDir: string) => JsonlStore;
  errorClasses: ReadonlyMap<string, ErrorConstructor>;
};

const TOOLS = ["read", "edit", "delete", "grep", "glob", "ls", "shell", "task"];

const isConstructable = (value: unknown): value is ErrorConstructor =>
  typeof value === "function" && isObject(value.prototype);

/**
 * Validates that an agent handle returned by the SDK exposes the lifecycle methods the worker invokes.
 * @param value - Unchecked value returned by `Agent.create` or `Agent.resume`.
 * @param mode - The request mode determining whether `send` or `summarize` is required.
 * @returns The validated agent handle.
 * @throws {TypeError} When the returned handle lacks required lifecycle methods.
 */
function checkAgent(value: unknown, mode: CursorRequest["mode"]): LocalAgent {
  const action = mode === "compact" ? "summarize" : "send";
  if (
    !isObject(value) ||
    typeof value["agentId"] !== "string" ||
    typeof value[action] !== "function" ||
    typeof value["close"] !== "function" ||
    typeof Reflect.get(value, Symbol.asyncDispose) !== "function"
  ) {
    throw new TypeError("invalid Cursor SDK local agent handle");
  }
  return value as LocalAgent;
}

/**
 * Narrows the pinned SDK at the dynamic import boundary without exposing an unchecked index signature.
 * @param value - The module namespace from the optional peer.
 * @returns The validated local agent surface and constructable error classes, if exposed.
 */
export function loadedSdk(value: unknown): CursorSdk | undefined {
  if (!isObject(value)) return undefined;
  const { Agent, JsonlLocalAgentStore } = value;
  if (
    !(typeof Agent === "function" || isObject(Agent)) ||
    !("create" in Agent) ||
    typeof Agent["create"] !== "function" ||
    !("resume" in Agent) ||
    typeof Agent["resume"] !== "function" ||
    !isConstructable(JsonlLocalAgentStore)
  ) {
    return undefined;
  }
  const create = (
    Agent["create"] as (options: AgentOptions) => Promise<unknown>
  ).bind(Agent);
  const resume = (
    Agent["resume"] as (id: string, options: AgentOptions) => Promise<unknown>
  ).bind(Agent);
  const errorClasses = new Map<string, ErrorConstructor>(
    Object.entries(value).flatMap(([name, entry]) =>
      isConstructable(entry) ? [[name, entry]] : [],
    ),
  );
  return {
    Agent: {
      create: async (options) => (await create(options)) as LocalAgent,
      resume: async (id, options) => (await resume(id, options)) as LocalAgent,
    },
    JsonlLocalAgentStore: JsonlLocalAgentStore as unknown as new (
      rootDir: string,
    ) => JsonlStore,
    errorClasses,
  };
}

/**
 * Opens a local conversation in the attempt's store; a missing checkpoint never falls back to creation.
 * @param sdk - The pinned SDK that implements the local agent.
 * @param input - The validated request and process-local credential/temp directory.
 * @param input.request - The prompt, judge, or compact command.
 * @param input.apiKey - The credential removed from the environment.
 * @param input.tmp - The attempt's private temporary directory.
 * @param mcpServers - Only this prompt's registered stdio servers, if any.
 * @returns The agent owned by this worker; null if a named conversation was not saved.
 */
export async function openLocalAgent(
  sdk: CursorSdk,
  input: { request: CursorRequest; apiKey: string; tmp: string },
  mcpServers: StdioMcpServers,
): Promise<LocalAgent | null> {
  const { request, apiKey, tmp } = input;
  const store = new sdk.JsonlLocalAgentStore(path.join(tmp, "sessions"));
  if (!isObject(store.agents) || typeof store.agents.get !== "function") {
    throw new TypeError("invalid Cursor SDK local agent store");
  }
  const hasMcp =
    request.mode === "prompt" && Object.keys(mcpServers).length > 0;
  const tools =
    request.mode === "judge" ? [] : hasMcp ? [...TOOLS, "mcp"] : [...TOOLS];
  const settingSources: AgentOptions["local"]["settingSources"] =
    request.mode === "prompt"
      ? request.projectRules
        ? ["user", "project"]
        : ["user"]
      : [];
  const options: AgentOptions = {
    apiKey,
    model: { id: request.model },
    tools,
    ...(hasMcp && { mcpServers }),
    local: {
      cwd: process.cwd(),
      settingSources,
      loadParentRules: false,
      enableAgentRetries: false,
      subagentInherit: {},
      store,
    },
  };
  const sessionId = request.mode === "judge" ? null : request.sessionId;
  if (sessionId === null)
    return checkAgent(await sdk.Agent.create(options), request.mode);
  const row = await store.agents.get({ agentId: sessionId });
  return row?.latestCheckpoint
    ? checkAgent(await sdk.Agent.resume(sessionId, options), request.mode)
    : null;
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
