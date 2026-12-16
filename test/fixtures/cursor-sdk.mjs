import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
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

function treatment(model) {
  const dir = path.join(process.env.CURSOR_CONFIG_DIR, "skills");
  const placedNames = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  const skill = path.join(dir, "greet");
  return JSON.stringify({
    model,
    placedNames,
    installedEvals: fs.existsSync(path.join(skill, "evals")),
    skill: fs.existsSync(path.join(skill, "SKILL.md"))
      ? fs.readFileSync(path.join(skill, "SKILL.md"), "utf8")
      : null,
  });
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
        const answer =
          prompt === "inspect the treatment"
            ? treatment(options.model.id)
            : "pong";
        keySeenByChild = execFileSync(
          process.execPath,
          ["-p", "JSON.stringify(process.env.CURSOR_API_KEY ?? null)"],
          { encoding: "utf8" },
        ).trim();
        await onDelta({ update: { type: "step-started", stepId: 0 } });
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
