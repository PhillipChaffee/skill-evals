import { expect, test } from "vitest";
import { finishJournal } from "../mcp/journal.js";
import type { McpCatalog } from "../mcp/types.js";

const catalog: McpCatalog = {
  servers: ["tracker"],
  directories: { tracker: "tracker" },
  tools: {
    tracker: {
      get: { description: "Get", inputSchema: {}, sequence: [{ text: "ok" }] },
    },
  },
};
const row = { claim: "c1", server: "tracker", tool: "get" };
const at = "2026-01-01T00:00:01Z";
const line = (value: unknown) => `${JSON.stringify(value)}\n`;
const admit = (overrides: Record<string, unknown>) =>
  line({ ...row, at, input: {}, ...overrides });
const completion = line({
  done: "c1",
  response: { text: "ok", isError: false },
});

test.each([
  "\n",
  "not json\n",
  "[]\n",
  admit({ at: "not-a-date" }),
  admit({ at: "2026-99-99T00:00:00Z" }),
  admit({ at: "123" }),
  admit({ claim: "" }),
  line({ ...row, at }),
  line({ done: "c1", response: { text: "ok", isError: "no" } }),
  line({ done: "c1", response: { text: "ok", isError: false, extra: 1 } }),
  admit({ server: "missing" }) + completion,
  admit({ tool: "constructor" }) + completion,
])("finishJournal rejects invalid journal data %j", (raw) => {
  const result = finishJournal(raw, catalog);
  expect(result.problems, raw).not.toEqual([]);
  expect(result.calls, raw).toEqual([]);
});
