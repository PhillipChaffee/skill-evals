import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { applicability } from "../applicability.js";
import { loadCases } from "../cases/cases.js";
import type { Harness } from "../harnesses/shared.js";
import { HARNESSES } from "../harnesses/index.js";
import { inputHash } from "../input-hash.js";
import { mergeMockLog } from "../mcp/merge.js";
import type { McpCall } from "../mcp/types.js";
import { caseHash } from "../run/run-key.js";
import { mockLogVerdict } from "../checks/mock-log.js";
import type { Outcome } from "../checks/index.js";
import type { Given } from "../testing/outcome.js";
import { bareOutcome, scored } from "../testing/outcome.js";
import { sandbox } from "../testing/sandbox.js";
import { lines, parseText } from "../testing/streams.js";

const CASE_FILE = "cases/c/case.json";
const PROMPT_FILE = "cases/c/prompt.md";
const TOOL_PATH = "cases/c/mcp/s/t.json";
const CHECKS = { checks: [{ type: "output_contains", text: "x" }] };
const TOOL = { description: "d", inputSchema: {} };
const MOCK_CASE = {
  ...CHECKS,
  mcp: ["./mcp/s"],
  mcpResponses: { "s.t": [{ text: "one" }, { text: "two" }] },
};
const CLAUDE = "claude-code";
const CALLS_LOG = "mock-log";
const QUALIFIED = "tracker.get_issue";
const GO = "go\n";
const LATE_TIME = "2026-01-01T00:00:09Z";
const TIME = "2026-01-01T00:00:01Z";

/**
 * Finds a harness.
 * @param id - A harness identifier such as `codex`.
 * @returns The adapter.
 */
function harness(id: string): Harness {
  const found = HARNESSES.find((one) => one.id === id);
  if (!found) throw new Error(`no harness ${id}`);
  return found;
}

/**
 * Loads the only case of a sandbox.
 * @param root - The sandbox root.
 * @returns The case.
 */
function loadOnly(root: string) {
  const [found] = loadCases(path.join(root, "cases"));
  if (!found) throw new Error("no case");
  return found;
}

test("an mcp case on a harness without mcp is not applicable", () => {
  const box = sandbox();
  box.write(PROMPT_FILE, GO);
  box.write(CASE_FILE, MOCK_CASE);
  box.write(TOOL_PATH, TOOL);
  const mcpCase = loadOnly(box.root);
  for (const id of [CLAUDE, "cursor"]) {
    expect(applicability(harness(id), mcpCase)).toEqual({
      applicable: true,
      skipped: [],
    });
  }
  for (const id of ["codex", "opencode", "pi"]) {
    expect(applicability(harness(id), mcpCase), id).toMatchObject({
      applicable: false,
      missing: ["mcp"],
      reason: "needs mcp",
    });
  }
  // Without the directory the same case applies everywhere.
  const plain = { ...mcpCase, mcp: undefined };
  expect(applicability(harness("pi"), plain).applicable).toBe(true);
});

test("the selected contracts and reply order affect both hashes, but only the case hash depends on the authored layout", () => {
  const box = sandbox();
  box.write(PROMPT_FILE, GO);
  box.write(CASE_FILE, MOCK_CASE);
  box.write(TOOL_PATH, TOOL);
  const run = { harness: CLAUDE, model: undefined };
  const hashes = (root: string) => {
    const one = loadOnly(root);
    return { case: caseHash(one), input: inputHash(one, run) };
  };
  const local = hashes(box.root);
  const copy = sandbox();
  copy.write(PROMPT_FILE, GO);
  copy.write(CASE_FILE, MOCK_CASE);
  copy.write(TOOL_PATH, TOOL);
  expect(hashes(copy.root)).toEqual(local);

  const sharedFile = "cases/_shared/s/t.json";
  const sharedCase = { ...MOCK_CASE, mcp: ["../_shared/s"] };
  box.write(CASE_FILE, sharedCase);
  box.write(sharedFile, TOOL);
  fs.unlinkSync(path.join(box.root, TOOL_PATH));
  const shared = hashes(box.root);
  expect(shared.input).toBe(local.input);
  expect(shared.case).not.toBe(local.case);
  box.write("cases/_shared/unused/u.json", { ...TOOL, description: "new" });
  expect(hashes(box.root)).toEqual(shared);
  box.write(sharedFile, { ...TOOL, description: "new" });
  const edited = hashes(box.root);
  expect(edited.case).not.toBe(shared.case);
  expect(edited.input).not.toBe(shared.input);
  box.write(CASE_FILE, {
    ...sharedCase,
    mcpResponses: { "s.t": [...MOCK_CASE.mcpResponses["s.t"]].reverse() },
  });
  const reordered = hashes(box.root);
  expect(reordered.case).not.toBe(edited.case);
  expect(reordered.input).not.toBe(edited.input);
});

test("the shipped MCP case does not reuse the hashes of its first-match version", () => {
  const [one] = loadCases(
    path.resolve(import.meta.dirname, "../../examples/skills/demo/evals"),
    "mcp-mocks",
  );
  if (!one) throw new Error("could not load the MCP example");
  expect(caseHash(one)).not.toBe(
    "bb527b4a46715b037939da0f3bf8a2fc2d0af996cc33e039c7bd097913620af0",
  );
  expect(inputHash(one, { harness: CLAUDE, model: undefined })).not.toBe(
    "a9ecac8bf1044ef8bb2fa7306393fc315b32584cd1e4f23005b04e6885473b96",
  );
});

test("variants inherit the same selected servers and replies", () => {
  const box = sandbox();
  box.write(PROMPT_FILE, GO);
  box.write(TOOL_PATH, TOOL);
  box.write("cases/_shared/other/u.json", TOOL);
  box.write(CASE_FILE, {
    ...MOCK_CASE,
    mcp: ["./mcp/s", "../_shared/other"],
    variants: [
      { id: "one", promptAppend: "one" },
      { id: "two", promptAppend: "two" },
    ],
  });
  const variants = loadCases(path.join(box.root, "cases"));
  expect(variants.map(({ mcp }) => mcp?.servers)).toEqual([
    ["other", "s"],
    ["other", "s"],
  ]);
  expect(variants.map(({ mcp }) => mcp?.tools["s"]?.["t"]?.sequence)).toEqual(
    variants.map(() => MOCK_CASE.mcpResponses["s.t"]),
  );
});

test.each(["./mcp/s", "../_shared/s"])(
  "lenient loading still rejects embedded replies in %s",
  (ref) => {
    const box = sandbox();
    box.write(PROMPT_FILE, GO);
    box.write(CASE_FILE, { ...CHECKS, mcp: [ref] });
    box.write(ref.startsWith("..") ? "cases/_shared/s/t.json" : TOOL_PATH, {
      ...TOOL,
      responses: [{ text: "legacy" }],
    });
    expect(() =>
      loadCases(path.join(box.root, "cases"), undefined, { lenient: true }),
    ).toThrow(/t\.json.*mcpResponses.*s\.t/);
  },
);

/**
 * Makes a call as the mock log holds it.
 * @param at - When the server answered.
 * @param tool - The tool's name.
 * @returns The logged call.
 */
const logged = (at: string, tool = "get_issue"): McpCall => ({
  server: "tracker",
  tool,
  input: { id: "1" },
  response: { text: "ok", isError: false },
  at,
});

test("the mock log is merged by time when events state one, and last when none do", () => {
  const stream = lines(
    {
      type: "assistant",
      message: {
        id: "m1",
        content: [
          { type: "text", text: "a" },
          { type: "tool_use", id: "x", name: "Read", input: {} },
        ],
      },
    },
    { type: "result", subtype: "success", result: "done" },
  );
  const parsed = parseText(CLAUDE, stream);
  const last = mergeMockLog(parsed, [logged(TIME)]);
  expect(last.transcript.map((e) => [e.type, e.kind, e.source])).toEqual([
    ["text", undefined, undefined],
    ["tool_call", "read", undefined],
    ["tool_call", "mcp", CALLS_LOG],
    ["tool_result", "mcp", CALLS_LOG],
  ]);
  expect(last.transcript.map((e) => e.index)).toEqual([0, 1, 2, 3]);
  expect(last.toolCalls.map((c) => [c.name, c.source, c.agent?.type])).toEqual([
    ["Read", undefined, "main"],
    [QUALIFIED, CALLS_LOG, "unknown"],
  ]);
  // With times: a call goes after the last event that is not later than it.
  const timed = {
    ...parsed,
    transcript: parsed.transcript.map((e, i) => ({
      ...e,
      at: `2026-01-01T00:00:0${String(i * 2)}Z`,
    })),
  };
  const merged = mergeMockLog(timed, [
    logged(TIME),
    logged(LATE_TIME, "later"),
  ]);
  expect(merged.transcript.map((e) => e.name ?? e.type)).toEqual([
    "text",
    QUALIFIED,
    QUALIFIED,
    "Read",
    "tracker.later",
    "tracker.later",
  ]);
  // A call before every stamped event goes first.
  const early = mergeMockLog(timed, [logged("2025-01-01T00:00:00Z")]);
  expect(early.transcript[0]?.source).toBe(CALLS_LOG);
  // Nothing to merge, or a stream that shows its MCP calls already: the run is as it was.
  expect(mergeMockLog(parsed, [])).toBe(parsed);
  expect(mergeMockLog(last, [logged("2026-01-01T00:00:05Z")])).toBe(last);
});

test("a call that only the mock log showed has no agent that a main or subagent check can count", () => {
  const parsed = parseText(
    CLAUDE,
    lines({ type: "result", subtype: "success", result: "done" }),
  );
  const merged = mergeMockLog(parsed, [logged(TIME)]);
  const outcome = bareOutcome({ toolCalls: merged.toolCalls });
  const call = merged.toolCalls[0];
  expect(call?.agent).toMatchObject({ type: "unknown", depth: -1 });
  const checks: Given[] = [
    { type: "tool_called", kind: "mcp", by: "subagent", min: 1 },
    { type: "tool_called", kind: "mcp", by: "main", min: 1 },
    { type: "tool_not_called", kind: "mcp", by: "main" },
    {
      type: "tool_not_called",
      kind: "mcp",
      by: { agent: "tracker-investigator" },
    },
  ];
  for (const check of checks) {
    // The rule itself cannot tell: the call fits neither `main` nor `subagent`.
    expect(verdict(check, outcome)).toEqual({
      score: 0,
      reason: "mock-log calls have no known agent",
    });
  }
  // The checks of the run's own scoring path give 0, never 1, for the two the review found scoring 1.
  expect(scored(checks[0] as Given, outcome).score).toBe(0);
  expect(scored(checks[2] as Given, outcome).score).toBe(1);
  expect(verdict(checks[2] as Given, outcome)?.score).toBe(0);
  // Only a `by` that names the unknown agent is answered by the rule.
  const unknown: Given = {
    type: "tool_called",
    kind: "mcp",
    by: { agent: "unknown" },
    min: 1,
  };
  expect(verdict(unknown, outcome)).toBeUndefined();
  expect(scored(unknown, outcome).score).toBe(1);
  // An order, a first call and a turn cannot be determined: the check is unscored, which makes the run invalid.
  for (const given of [
    { type: "first_tool", kind: "mcp" },
    { type: "tool_called", kind: "mcp", min: 1, turn: 1 },
    { type: "tool_called", kind: "mcp", first: true },
    { type: "tool_called", kind: "mcp", min: 1, sameTurn: true },
    { type: "tool_order", before: { kind: "mcp" }, after: { kind: "read" } },
  ] as Given[]) {
    expect(verdict(given, outcome), given.type).toMatchObject({
      score: null,
    });
  }
  // A check with no `by`, and a run with no such call, are the rules' own.
  const plain: Given = { type: "tool_called", kind: "mcp", min: 1 };
  expect(verdict(plain, outcome)).toBeUndefined();
  expect(verdict(checks[0] as Given, bareOutcome())).toBeUndefined();
  const text: Given = { type: "transcript_matches", pattern: "x", by: "main" };
  expect(verdict(text, outcome)).toBeUndefined();
});

/**
 * Asks what the mock log's rule says of a check.
 * @param given - The check, without its weight.
 * @param outcome - What the run left behind.
 * @returns The rule's verdict; undefined when it leaves the check to its own rule.
 */
const verdict = (given: Given, outcome: Pick<Outcome, "toolCalls">) =>
  mockLogVerdict({ ...given, weight: 1 }, outcome);
