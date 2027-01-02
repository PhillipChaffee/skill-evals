import assert from "node:assert/strict";
import { test } from "node:test";
import { MockLanguageModelV4 } from "ai/test";
import { SYSTEM, answer } from "./src/support.ts";

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};

function model(stopAfter: number) {
  let calls = 0;
  return new MockLanguageModelV4({
    doGenerate: async () => {
      calls += 1;
      return calls > stopAfter
        ? {
            content: [{ type: "text", text: "UPS has it." }],
            finishReason: { unified: "stop", raw: undefined },
            usage,
            warnings: [],
          }
        : {
            content: [
              {
                type: "tool-call",
                toolCallId: `call-${calls}`,
                toolName: "getOrder",
                input: '{"orderId":"A-1002"}',
              },
            ],
            finishReason: { unified: "tool-calls", raw: undefined },
            usage,
            warnings: [],
          };
    },
  });
}

test("sends the system prompt, the question and the tool", async () => {
  const mock = model(1);
  await answer(mock, "Where is A-1002?");
  const [call] = mock.doGenerateCalls;
  assert.equal(call?.prompt[0]?.role, "system");
  assert.equal(call?.prompt[0]?.content, SYSTEM);
  assert.match(JSON.stringify(call?.prompt[1]), /Where is A-1002\?/);
  assert.match(JSON.stringify(call?.tools), /"orderId"/);
});

test("runs the tool, sends its result back and returns the final text", async () => {
  const mock = model(1);
  assert.equal(await answer(mock, "Where is A-1002?"), "UPS has it.");
  assert.equal(mock.doGenerateCalls.length, 2);
  assert.match(JSON.stringify(mock.doGenerateCalls[1]?.prompt), /shipped/);
});

test("stops after 5 steps", async () => {
  const mock = model(Infinity);
  await answer(mock, "Where is A-1002?").catch(() => undefined);
  assert.equal(mock.doGenerateCalls.length, 5);
});
