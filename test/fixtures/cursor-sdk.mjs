import { execFileSync } from "node:child_process";
import process from "node:process";
import { setImmediate } from "node:timers/promises";

export const keySeenAtImport = process.env.CURSOR_API_KEY;
export let created;
export let sent;
export let keySeenByChild;
export let closeCount = 0;
export let disposed = false;
export let waitCount = 0;

export class AuthenticationError extends Error {}
export class ConfigurationError extends Error {}
export class RateLimitError extends Error {}

export class JsonlLocalAgentStore {
  constructor(rootDir) {
    this.rootDir = rootDir;
  }
}

export class Agent {
  static async create(options) {
    created = options;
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
        await onDelta({
          update: {
            type: "text-delta",
            text: prompt === "bad-delta" ? null : "pong",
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
            const code = {
              "limit-reached": "run_limit_reached",
              "terminal-throttle": "resource_exhausted",
              "terminal-permission": "permission_denied",
              "terminal-config": "invalid_argument",
            }[prompt];
            return code
              ? {
                  status: "error",
                  error: { code, message: options.apiKey },
                  usage: { inputTokens: 6, outputTokens: 1 },
                }
              : { status: "finished", result: "pong" };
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
