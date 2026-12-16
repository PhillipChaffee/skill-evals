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

const tracked = { ready: "tracker", turn: 0, tools: ["get"] };
const ready = line(tracked);

test("discovery is per server per prompt and never advances a queue", () => {
  expect(finishJournal("", catalog, [0]).problems).toHaveLength(1);
  expect(finishJournal(ready + ready, catalog, [0])).toEqual({
    calls: [],
    problems: [],
  });
  expect(finishJournal(ready, catalog, [0, 2]).problems).toHaveLength(1);
  expect(finishJournal(ready, catalog).problems).toEqual([
    "journal line 1: unexpected record shape",
  ]);
  expect(
    finishJournal(ready + admit({}) + completion, catalog, [0]).calls[0]
      ?.response.text,
  ).toBe("ok");
});

test("discovery requires every registered server and turn, even without tools", () => {
  const withEmpty = { ...catalog, servers: [...catalog.servers, "empty"] };
  const empty = { ready: "empty", turn: 0, tools: [] };
  const partial = ready + line(empty);
  expect(finishJournal(partial, withEmpty, [0])).toEqual({
    calls: [],
    problems: [],
  });
  expect(finishJournal(partial, withEmpty, [0, 2]).problems).toEqual([
    expect.stringMatching(/tracker.*turn 2/),
    expect.stringMatching(/empty.*turn 2/),
  ]);
  expect(finishJournal("", withEmpty, [])).toEqual({
    calls: [],
    problems: [],
  });
  expect(finishJournal(ready, withEmpty, []).problems).toEqual([
    expect.stringMatching(/unexpected discovery receipt.*tracker.*turn 0/),
  ]);
  const second = line({ ...empty, turn: 2 }) + line({ ...tracked, turn: 2 });
  expect(finishJournal(partial + second, withEmpty, [0, 2]).problems).toEqual(
    [],
  );
});

test.each([
  { ...tracked, ready: "" },
  { ...tracked, turn: -1 },
  { ...tracked, turn: 1.5 },
  { ...tracked, turn: "0" },
  { ...tracked, turn: Number.MAX_SAFE_INTEGER + 1 },
  { ...tracked, tools: undefined },
  { ...tracked, tools: { get: true } },
  { ...tracked, tools: [1] },
  { ...tracked, extra: true },
])("rejects malformed discovery record %j", (receipt) => {
  expect(finishJournal(ready + line(receipt), catalog, [0]).problems).toEqual([
    "journal line 2: unexpected record shape",
  ]);
});

test.each([
  [{ ...tracked, ready: "unregistered" }, /unregistered/],
  [{ ...tracked, turn: 2 }, /turn 2/],
  [{ ...tracked, tools: [] }, /tools/],
  [{ ...tracked, tools: ["wrong"] }, /tools/],
  [{ ...tracked, tools: ["get", "get"] }, /tools/],
] as const)("rejects unexpected discovery record %j", (receipt, reason) => {
  expect(finishJournal(ready + line(receipt), catalog, [0]).problems).toEqual([
    expect.stringMatching(reason),
  ]);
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
