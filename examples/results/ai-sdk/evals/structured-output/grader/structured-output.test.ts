import assert from "node:assert/strict";
import { test } from "node:test";
import { MockLanguageModelV4 } from "ai/test";
import { extractInvoice } from "./src/invoice.ts";

const invoice = { number: "2026-17", total: 129.5, currency: "EUR" };

function reply(text: string) {
  return new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{ type: "text", text }],
      finishReason: { unified: "stop", raw: undefined },
      usage: {
        inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 1, text: 1, reasoning: 0 },
      },
      warnings: [],
    }),
  });
}

test("asks for the schema and returns the invoice", async () => {
  const mock = reply(JSON.stringify(invoice));
  assert.deepEqual(
    await extractInvoice(mock, "Invoice 2026-17, EUR 129.50"),
    invoice,
  );
  const [call] = mock.doGenerateCalls;
  assert.equal(call?.responseFormat?.type, "json");
  assert.match(JSON.stringify(call?.responseFormat), /"currency"/);
  assert.match(JSON.stringify(call?.prompt), /EUR 129\.50/);
});

test("returns null when the reply does not fit the schema", async () => {
  const wrong = JSON.stringify({ ...invoice, total: "a lot" });
  assert.equal(await extractInvoice(reply(wrong), "an invoice"), null);
  assert.equal(await extractInvoice(reply("no JSON"), "an invoice"), null);
});

test("lets a failed request reach the caller", async () => {
  const mock = new MockLanguageModelV4({
    doGenerate: async () => {
      throw new Error("the provider is down");
    },
  });
  await assert.rejects(extractInvoice(mock, "an invoice"), /provider is down/);
});
