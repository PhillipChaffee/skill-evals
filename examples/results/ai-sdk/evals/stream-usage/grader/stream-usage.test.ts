import assert from "node:assert/strict";
import { test } from "node:test";
import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { streamAnswer } from "./src/stream.ts";

const text = [
  { type: "text-start" as const, id: "1" },
  { type: "text-delta" as const, id: "1", delta: "Hello" },
  { type: "text-delta" as const, id: "1", delta: ", world" },
];

function finish(cacheRead: number | undefined, reasoning: number | undefined) {
  return [
    { type: "text-end" as const, id: "1" },
    {
      type: "finish" as const,
      finishReason: { unified: "stop" as const, raw: undefined },
      usage: {
        inputTokens: {
          total: 100,
          noCache: undefined,
          cacheRead,
          cacheWrite: undefined,
        },
        outputTokens: { total: 50, text: undefined, reasoning },
      },
    },
  ];
}

function model(
  end: ReturnType<typeof finish> | [{ type: "error"; error: Error }],
) {
  return new MockLanguageModelV4({
    doStream: async () => ({
      stream: simulateReadableStream({ chunks: [...text, ...end] }),
    }),
  });
}

test("passes each piece on and returns the text and the token counts", async () => {
  const pieces: string[] = [];
  const result = await streamAnswer(model(finish(80, 30)), "Hi?", (piece) => {
    pieces.push(piece);
  });
  assert.deepEqual(pieces, ["Hello", ", world"]);
  assert.deepEqual(result, {
    text: "Hello, world",
    inputTokens: 100,
    cachedInputTokens: 80,
    reasoningTokens: 30,
  });
});

test("uses 0 for a count that is not reported", async () => {
  const end = finish(undefined, undefined);
  const result = await streamAnswer(model(end), "Hi?", () => undefined);
  assert.equal(result.cachedInputTokens, 0);
  assert.equal(result.reasoningTokens, 0);
});

test("rejects with the model's error", async () => {
  const end: [{ type: "error"; error: Error }] = [
    { type: "error", error: new Error("the stream broke") },
  ];
  await assert.rejects(
    streamAnswer(model(end), "Hi?", () => undefined),
    /the stream broke/,
  );
});
