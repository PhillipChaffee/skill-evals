import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { loadCatalog } from "../mcp/mocks.js";
import type { McpContract } from "../mcp/types.js";
import { sandbox } from "../testing/sandbox.js";

const CONTRACT: McpContract = {
  description: "d",
  inputSchema: { type: "object" },
};
const TOOL_FILE = "s/t.json";
const ONLY_TOOL_FILES = /only regular files named <tool>\.json/;

/**
 * Plants a case and writes files relative to its `cases/evals/` tree, then loads via `loadCatalog`.
 * @param files - Paths relative to `cases/evals/c/mcp/` mapped to content (JSON-encoded when not a string).
 * @param refs - Explicit `mcp` references to pass to `loadCatalog`.
 * @returns The sandbox, case location, and loader thunk.
 */
function planted(
  files: Record<string, unknown>,
  refs: readonly string[] | undefined,
) {
  const box = sandbox();
  const root = path.join(box.root, "cases", "evals");
  const dir = path.join(root, "c");
  box.write("cases/evals/c/prompt.md", "go\n");
  const file = box.write("cases/evals/c/case.json", {
    checks: [{ type: "output_contains", text: "x" }],
  });
  for (const [name, content] of Object.entries(files)) {
    box.write(`cases/evals/c/mcp/${name}`, content);
  }
  const where = { dir, file, root };
  return { box, where, load: () => loadCatalog(where, refs, undefined) };
}

test("explicit server directories load in sorted order, and a case without refs or mcp/ has none", () => {
  const { load } = planted(
    { "wiki/page-1.json": CONTRACT, "tracker/get.json": CONTRACT },
    ["./mcp/wiki", "./mcp/tracker"],
  );
  expect(load()?.servers).toEqual(["tracker", "wiki"]);
  expect(planted({}, undefined).load()).toBeUndefined();
});

test.each([
  [
    "an unknown key of a tool file",
    { files: { [TOOL_FILE]: { ...CONTRACT, extra: 1 } }, refs: ["./mcp/s"] },
    /unknown key "extra"/,
  ],
  [
    "a tool file that is not JSON",
    { files: { [TOOL_FILE]: "{" }, refs: ["./mcp/s"] },
    /s\/t\.json/,
  ],
  [
    "a tool file that is not an object",
    { files: { [TOOL_FILE]: "[]" }, refs: ["./mcp/s"] },
    /must be an object/,
  ],
  [
    "a description that is no string",
    {
      files: { [TOOL_FILE]: { ...CONTRACT, description: 1 } },
      refs: ["./mcp/s"],
    },
    /"description" must be a string/,
  ],
  [
    "an inputSchema that is no object",
    {
      files: { [TOOL_FILE]: { ...CONTRACT, inputSchema: [] } },
      refs: ["./mcp/s"],
    },
    /"inputSchema" must be an object/,
  ],
  [
    "a server name with a capital",
    { files: { "Tracker/t.json": CONTRACT }, refs: ["./mcp/Tracker"] },
    /invalid server name "Tracker"/,
  ],
  [
    "a server name starting with a digit",
    { files: { "1server/t.json": CONTRACT }, refs: ["./mcp/1server"] },
    /invalid server name "1server"/,
  ],
  [
    "a server name with a double underscore",
    { files: { "a__b/t.json": CONTRACT }, refs: ["./mcp/a__b"] },
    /without "__"/,
  ],
  [
    "a file where a server directory belongs",
    { files: { tracker: "x" }, refs: ["./mcp/tracker"] },
    /is not a directory/,
  ],
  [
    "a tool name that starts with a digit",
    { files: { "s/1t.json": CONTRACT }, refs: ["./mcp/s"] },
    ONLY_TOOL_FILES,
  ],
  [
    "a tool name with an uppercase letter",
    { files: { "s/Get.json": CONTRACT }, refs: ["./mcp/s"] },
    ONLY_TOOL_FILES,
  ],
  [
    "a file that is no .json",
    { files: { "s/t.txt": "x" }, refs: ["./mcp/s"] },
    ONLY_TOOL_FILES,
  ],
  [
    "a subdirectory inside a server directory",
    { files: { "s/nested.json/t.json": CONTRACT }, refs: ["./mcp/s"] },
    ONLY_TOOL_FILES,
  ],
])("mcp layout: %s is a load error", (_name, spec, message) => {
  expect(planted(spec.files, spec.refs).load).toThrow(message);
});

test("mcp layout: an empty server and linked tool files are load errors", () => {
  const bare = planted({}, ["./mcp/s"]);
  fs.mkdirSync(path.join(bare.where.dir, "mcp/s"), { recursive: true });
  expect(bare.load).toThrow(/s: holds no tool files/);

  const linked = planted({ [TOOL_FILE]: CONTRACT }, ["./mcp/s"]);
  const under = path.join(linked.where.dir, "mcp/s");
  fs.symlinkSync("t.json", path.join(under, "u.json"));
  expect(linked.load).toThrow(/links are not followed/);

  const absLinked = planted({ [TOOL_FILE]: CONTRACT }, ["./mcp/s"]);
  const absUnder = path.join(absLinked.where.dir, "mcp/s");
  fs.symlinkSync(path.join(absUnder, "t.json"), path.join(absUnder, "u.json"));
  expect(absLinked.load).toThrow(/links outside/);

  const escaping = planted({ [TOOL_FILE]: CONTRACT }, ["./mcp/s"]);
  fs.symlinkSync(
    path.join(escaping.where.dir, "case.json"),
    path.join(escaping.where.dir, "mcp/s/escape.json"),
  );
  expect(escaping.load).toThrow(/link/i);
});

test("mcp layout: an implicit case mcp entry without explicit refs gets a migration diagnostic", () => {
  const withServer = planted({ "tracker/get.json": CONTRACT }, undefined);
  expect(withServer.load).toThrow(/\.\/mcp\/tracker/);

  const empty = planted({}, undefined);
  fs.mkdirSync(path.join(empty.where.dir, "mcp"));
  expect(empty.load).toThrow(/explicit "mcp" references/);

  const file = planted({}, undefined);
  fs.writeFileSync(path.join(file.where.dir, "mcp"), "x");
  expect(file.load).toThrow(/explicit "mcp" references/);

  const link = planted({}, undefined);
  fs.symlinkSync(
    path.join(link.where.dir, "case.json"),
    path.join(link.where.dir, "mcp"),
  );
  expect(link.load).toThrow(/explicit "mcp" references/);
});
