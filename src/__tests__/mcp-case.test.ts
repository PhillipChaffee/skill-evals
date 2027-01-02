import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { applicability } from "../applicability.js";
import { loadCases } from "../cases/cases.js";
import type { Harness } from "../harnesses/shared.js";
import { HARNESSES } from "../harnesses/index.js";
import { inputHash } from "../input-hash.js";
import { caseHash } from "../run/run-key.js";
import { sandbox } from "../testing/sandbox.js";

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
const GO = "go\n";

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
