import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { acceptanceAnswer } from "./acceptance.mjs";
import { readCode } from "./store.mjs";

export function continuation(options, action, agentId, state = {}, ctx) {
  const { actions, record, mcp, RateLimitError } = ctx;
  function save() {
    if (state.mode === "missing-row") return;
    options.local.store.save({
      agentId,
      latestCheckpoint: state.mode === "missing-checkpoint" ? null : state,
      fixtureCredential: options.apiKey,
    });
  }
  return {
    agentId,
    async send(prompt, { onDelta, limits }) {
      const { cwd, settingSources, loadParentRules } = options.local;
      const sources = settingSources.join(",");
      if (
        !options.tools.includes("read") ||
        (sources !== "user" &&
          !(sources === "user,project" && loadParentRules === false))
      )
        throw new Error("prompt options were not restored");
      const text = prompt.trimEnd().split("\n").at(-1);
      const emit = (update) => onDelta({ update });
      emit({ type: "step-started", stepId: 0 });
      if (options.model.id.startsWith("acceptance-")) {
        const { answer, limited } = await acceptanceAnswer(
          options,
          prompt,
          emit,
          limits,
          state,
          mcp,
        );
        if (!limited) emit({ type: "text-delta", text: answer });
        return {
          async wait() {
            save();
            return limited
              ? { status: "error", error: { code: "run_limit_reached" } }
              : { status: "finished", result: answer };
          },
        };
      }
      if (options.mcpServers && !/^(?:mcp:idle|tracker)/.test(text))
        await mcp.mock(options, "tracker", () => "pong");
      let answer = "pong";
      if (text.startsWith("session:save")) {
        state = { memory: readCode(options, emit), mode: text.split(":")[2] };
        answer = "saved";
      } else if (text === "session:follow") {
        answer =
          readCode(options, emit) === state.memory ? state.memory : "FRESH";
      } else if (text === "session:recall") {
        answer = state.summary ?? "FRESH";
      } else if (text === "session:fresh") {
        answer = state.memory ?? state.summary ?? "FRESH";
      } else if (text === "rules:edit") {
        fs.appendFileSync(path.join(cwd, "AGENTS.md"), "Actor edited this.\n");
      } else if (text === "legacy auth paths") {
        const files = [
          ".cursor/auth.json",
          ".config/cursor/auth.json",
          ".cursor/sdk/auth.json",
        ].map((name) => path.join(process.env.HOME, name));
        answer = JSON.stringify(files.map((file) => fs.existsSync(file)));
        for (const file of files) {
          fs.mkdirSync(path.dirname(file), { recursive: true });
          fs.writeFileSync(file, "{}");
        }
      } else if (text.startsWith("mcp:idle") || text.startsWith("tracker")) {
        answer = await mcp.mcpAnswer(options, text, emit);
        if (text === "mcp:idle:broken-stale")
          await mcp.mockWithStaleDiscovery(options);
      }
      const firstTry =
        text === "tracker retry" &&
        !actions().some((row) => row.prompt === prompt);
      record(options, action, agentId, {
        prompt,
        answer,
        local: { settingSources, loadParentRules },
      });
      emit({ type: "text-delta", text: answer });
      return {
        async wait() {
          save();
          if (firstTry) throw new RateLimitError("fixture retry");
          return { status: "finished", result: answer };
        },
      };
    },
    async summarize() {
      if (
        options.local.settingSources.length ||
        options.mcpServers ||
        options.tools.includes("mcp")
      )
        throw new Error("compaction can start MCP");
      record(options, "summarize", agentId, {});
      return {
        async *stream() {
          yield { type: "system", agent_id: agentId, run_id: "summary-run" };
          const base = {
            type: "summary",
            agent_id: agentId,
            run_id: "summary-run",
          };
          yield { ...base, status: "running" };
          if (state.mode === "absent-summary") return;
          if (state.mode === "failed-summary")
            yield { ...base, status: "error" };
          else
            yield {
              ...base,
              status: "completed",
              ...(state.mode === "fallback-summary" && { fallback: true }),
              ...(state.mode === "reported-usage" && { fallback: false }),
            };
        },
        async wait() {
          state = { summary: state.memory, mode: state.mode };
          save();
          return {
            status: state.mode === "failed-wait" ? "error" : "finished",
            result: `PRIVATE SUMMARY: ${state.summary}`,
            ...(state.mode === "reported-usage" && {
              usage: { inputTokens: 7, outputTokens: 2 },
            }),
          };
        },
      };
    },
    async [Symbol.asyncDispose]() {},
    close() {},
  };
}
