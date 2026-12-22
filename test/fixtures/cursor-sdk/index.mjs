import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import process from "node:process";
import { setImmediate } from "node:timers/promises";
import { URL } from "node:url";
import { continuation } from "./continuation.mjs";
import { judgeAgent, judgeOptions } from "./judge.mjs";
import { createMcpClient } from "./mcp.mjs";
import { JsonlLocalAgentStore, createActionLog, treatment } from "./store.mjs";

export { JsonlLocalAgentStore };

export const keySeenAtImport = process.env.CURSOR_API_KEY;
export let created;
export let sent;
export let keySeenByChild;
export let closeCount = 0;
export let disposed = false;
export let waitCount = 0;
export let mockSawKey;
export let rawMcpErrors = [];

export class AuthenticationError extends Error {}
export class ConfigurationError extends Error {}
export class RateLimitError extends Error {}

const actionLog = createActionLog(new URL("./actions.jsonl", import.meta.url));
const mcp = createMcpClient({
  onMockSawKey: (seen) => {
    mockSawKey = seen;
  },
  onRawMcpError: (flag) => {
    rawMcpErrors.push(flag);
  },
});
const continuationContext = {
  actions: actionLog.actions,
  record: actionLog.record,
  mcp,
  RateLimitError,
};

export class Agent {
  static async resume(id, options) {
    const row = await options.local.store.agents.get({ agentId: id });
    const checkpoint = row?.latestCheckpoint;
    const agentId =
      checkpoint?.mode === "different-id" ? "fixture-replacement" : id;
    if (!checkpoint || id.startsWith("bc-"))
      actionLog.record(options, "invalid-resume", id, {});
    return continuation(
      options,
      "resume",
      agentId,
      checkpoint ?? {},
      continuationContext,
    );
  }

  static async create(options) {
    created = options;
    if (options.model.id.startsWith("acceptance-"))
      return options.tools.length
        ? continuation(
            options,
            "create",
            `local-${randomUUID()}`,
            {},
            continuationContext,
          )
        : judgeAgent(options, actionLog.record, "acceptance");
    if (options.model.id.startsWith("fixture-judge-"))
      return judgeAgent(options, actionLog.record);
    if (options.model.id === "session-model")
      return continuation(
        options,
        "create",
        `local-${randomUUID()}`,
        {},
        continuationContext,
      );
    if (options.model.id === "bad-model")
      throw new ConfigurationError(options.apiKey);
    if (options.model.id === "unauthorized")
      throw new AuthenticationError(options.apiKey);
    return {
      agentId: "fixture-agent",
      async send(prompt, { onDelta, limits }) {
        sent = { prompt, limits };
        keySeenByChild = execFileSync(
          process.execPath,
          ["-p", "JSON.stringify(process.env.CURSOR_API_KEY ?? null)"],
          { encoding: "utf8" },
        ).trim();
        await onDelta({ update: { type: "step-started", stepId: 0 } });
        const toolCalls = [];
        const emit = (update) => {
          if (update.type.includes("tool-call")) toolCalls.push(update.type);
          onDelta({ update });
        };
        const answer =
          prompt.startsWith("mcp:") ||
          prompt.includes("SHOP-7") ||
          prompt === "tracker judge"
            ? await mcp.mcpAnswer(options, prompt, emit)
            : prompt === "inspect the treatment"
              ? treatment(options.model.id)
              : "pong";
        if (prompt === "tracker judge")
          actionLog.record(options, "fixture-judge-actor", "fixture-agent", {
            prompt,
            options: judgeOptions(options),
            send: { limits, toolCalls },
          });
        await onDelta({
          update: {
            type: "text-delta",
            text: prompt === "bad-delta" ? null : answer,
          },
        });
        if (prompt === "send-error" || prompt === "bad-delta")
          throw new Error(options.apiKey);
        if (prompt === "loud") {
          process.stdout.write("non-protocol stdout\n");
          process.stderr.write(`${options.apiKey}\n`);
        }
        return {
          async wait() {
            waitCount++;
            if (prompt === "wait-error") throw new Error(options.apiKey);
            if (prompt === "rate-limit")
              throw new RateLimitError(options.apiKey);
            const code =
              prompt === "limit-reached"
                ? "run_limit_reached"
                : prompt.startsWith("terminal:")
                  ? prompt.slice("terminal:".length)
                  : undefined;
            return code
              ? {
                  status: "error",
                  error: { code, message: `HTTP 429 ${options.apiKey}` },
                  usage: { inputTokens: 6, outputTokens: 1 },
                }
              : { status: "finished", result: answer };
          },
        };
      },
      async [Symbol.asyncDispose]() {
        if (closeCount)
          throw new Error("close released the lease before disposal");
        await setImmediate();
        if (sent.prompt === "dispose-error") throw new Error(options.apiKey);
        disposed = true;
      },
      close() {
        closeCount++;
      },
    };
  }
}
