import { randomUUID } from "node:crypto";
import { treatment } from "./store.mjs";

export function judgeOptions(options) {
  return {
    tools: options.tools,
    local: { settingSources: options.local.settingSources },
    mcpServers: options.mcpServers && Object.keys(options.mcpServers),
    placedNames: JSON.parse(treatment(options.model.id)).placedNames,
  };
}

export function judgeAgent(
  options,
  record,
  mode = options.model.id.slice("fixture-judge-".length),
) {
  const id = `fixture-judge-${randomUUID()}`;
  return {
    agentId: id,
    async send(prompt, { onDelta, limits }) {
      const updates = [];
      const emit = (update) => {
        updates.push(update.type);
        onDelta({ update });
      };
      const answer =
        mode === "acceptance" && !prompt.includes("<answer>\n4\n</answer>")
          ? '{"reason":"The answer is not 4.","verdict":"fail"}'
          : '{"reason":"2 + 2 = 4.","verdict":"pass"}';
      if (mode !== "no-step") {
        emit({ type: "step-started", stepId: 0 });
        emit({
          type: "tool-requests-listed",
          callCount: mode === "request" ? 1 : 0,
        });
        if (mode === "extra-step") emit({ type: "step-started", stepId: 1 });
        if (mode === "repeated-step") emit({ type: "step-started", stepId: 0 });
        if (
          mode === "tool" ||
          (options.tools.includes("read") &&
            prompt.includes("judge-target.txt"))
        ) {
          const toolCall = { type: "read", args: { path: "judge-target.txt" } };
          emit({ type: "tool-call-started", callId: "read", toolCall });
          emit({
            type: "tool-call-completed",
            callId: "read",
            toolCall: {
              ...toolCall,
              result: { status: "success", value: { content: "fixture" } },
            },
          });
        } else if (mode === "partial") {
          emit({ type: "partial-tool-call" });
        }
        emit({ type: "text-delta", text: answer });
        const completed = {
          type: "model-call-completed",
          modelCallId: "first",
          usage: {
            inputTokens: 6,
            outputTokens: 1,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
          },
        };
        if (mode !== "no-model-call") emit(completed);
        emit({ type: "step-completed", stepId: mode === "extra-step" ? 1 : 0 });
        if (mode === "extra-model-call")
          emit({ ...completed, modelCallId: "second" });
        if (mode === "replayed-model-call") emit(completed);
        if (mode === "bad-model-call")
          emit({ ...completed, modelCallId: null });
      }
      record(options, "fixture-judge", id, {
        prompt,
        options: judgeOptions(options),
        send: {
          limits,
          toolCalls: updates.filter((type) => type.includes("tool-call")),
        },
      });
      return {
        async wait() {
          if (mode === "limit")
            return {
              status: "error",
              error: { code: "run_limit_reached" },
              result: answer,
            };
          return {
            status: "finished",
            result: mode === "empty" ? " " : answer,
            usage: { inputTokens: 6, outputTokens: 1 },
          };
        },
      };
    },
    async [Symbol.asyncDispose]() {},
    close() {},
  };
}
