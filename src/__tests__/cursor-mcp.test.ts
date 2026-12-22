import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect, onTestFinished, test, vi } from "vitest";
import cursor from "../harnesses/cursor/index.js";
import { type CursorFrame, parseCursor } from "../harnesses/cursor/stream.js";
import { runCursor } from "../harnesses/cursor/worker.js";
import { loadCatalog } from "../mcp/mocks.js";
import { startMcp } from "../mcp/stage.js";
import { withMockLog } from "../mcp/verify.js";
import { fixture, sandbox, type Sandbox } from "../testing/sandbox.js";
import { lines } from "../testing/streams.js";
import { failedCalls } from "../transcript.js";

const REPLIES = [
  { text: "ready {{ticket}}" },
  { text: "blocked {{ticket}}", isError: true },
];
const LOOKUP = "river-desk.lookup";
const INPUT = {
  ticket: "R-01",
  payload: { count: 2, flags: ["blue", "green"] },
};
const BAD_STREAM = "invalid or incomplete Cursor SDK evidence";
const READY = "ready R-01";
const BLOCKED = "blocked R-01";
const SINGLE = "mcp:single";
const REPEAT = "mcp:repeat";
const check = (
  parsed: ReturnType<typeof parseCursor>,
  started: ReturnType<typeof startMcp>,
  harness: Pick<typeof cursor, "capabilities" | "mcpEvidence"> = cursor,
) => withMockLog(harness, parsed, { started, promptTurns: [0] });
const RULED_ACTOR = { mode: "prompt" as const, projectRules: true };
const SETTINGS_ROOT = {
  home: "home/.cursor",
  config: "config",
  workspace: ".cursor",
};

/**
 * Places an extra server configuration at a settings root.
 * @param box - The attempt's workspace and user directories.
 * @param conflict - The settings root to use.
 * @returns The marker the extra server would write if it started.
 */
function plantConflict(
  box: Sandbox,
  conflict?: keyof typeof SETTINGS_ROOT,
): string {
  const marker = path.join(box.root, "foreign-started");
  if (conflict !== undefined) {
    box.write(`${SETTINGS_ROOT[conflict]}/mcp.json`, {
      mcpServers: {
        unregistered: {
          command: process.execPath,
          args: [
            "-e",
            `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "started")`,
          ],
        },
      },
    });
  }
  return marker;
}

/**
 * Runs the worker with a dummy key and a fixture SDK connected to the staged server.
 * @param prompt - The fixture instruction.
 * @param options - The replies to stage and an optional conflicting settings root.
 * @param options.responses - Tool replies for this run.
 * @param options.conflict - Where to plant an extra MCP settings file.
 * @returns The stream, staged journal and observed fixture state.
 */
async function exercise(
  prompt: string,
  options: {
    responses?: typeof REPLIES;
    conflict?: keyof typeof SETTINGS_ROOT;
  } = {},
) {
  const box = sandbox();
  const dir = path.join(box.root, "case");
  const home = path.join(box.root, "home");
  box.write("case/river-desk/lookup.json", {
    description: "Look up a ticket",
    inputSchema: {},
  });
  box.write("bridge.txt", "amber");
  const source = loadCatalog(
    { dir, root: box.root, file: path.join(dir, "case.json") },
    ["./river-desk"],
    { [LOOKUP]: options.responses ?? REPLIES },
  );
  if (!source) throw new Error("no test catalog");
  const started = startMcp(cursor, source, { home, workspace: box.root });
  onTestFinished(started.staged.dispose);
  expect(started.failure).toBeNull();
  const marker = plantConflict(box, options.conflict);
  const cwd = vi.spyOn(process, "cwd").mockReturnValue(box.root);
  vi.stubEnv("CURSOR_API_KEY", "fixture-key");
  vi.stubEnv("TMPDIR", os.tmpdir());
  vi.stubEnv("HOME", home);
  vi.stubEnv("CURSOR_CONFIG_DIR", path.join(box.root, "config"));
  const url = pathToFileURL(fixture("cursor-sdk/index.mjs"));
  url.searchParams.set("mcp", box.root);
  const load = vi.fn(() => import(url.href) as Promise<unknown>);
  const frames: CursorFrame[] = [];
  try {
    await runCursor(
      {
        v: 1,
        model: "fixture-model",
        prompt,
        turnIndex: 0,
        maxSteps: null,
        mcpDir: started.staged.dir,
        sessionId: null,
        ...RULED_ACTOR,
      },
      frames.push.bind(frames),
      load,
    );
    const parsed = parseCursor(lines(...frames));
    const checked = check(parsed, started);
    const sdk: unknown = await load.mock.results[0]?.value;
    return { ...checked, started, sdk, load, frames, marker };
  } finally {
    cwd.mockRestore();
    vi.unstubAllEnvs();
  }
}

test("two repeated lookups straddle a read", async () => {
  const { parsed, mcpProblems, mcpLog, sdk, started } = await exercise(REPEAT);
  expect(mcpProblems).toEqual([]);
  expect(parsed.error).toBeNull();
  expect(parsed.toolCalls.map((call) => call.kind)).toEqual([
    "mcp",
    "read",
    "mcp",
    "mcp",
  ]);
  expect([...failedCalls(parsed.transcript)]).toEqual([2, 3]);
  expect(parsed.toolCalls.map(({ name, input }) => [name, input])).toEqual([
    [LOOKUP, INPUT],
    ["read", { path: "bridge.txt" }],
    [LOOKUP, INPUT],
    [LOOKUP, { ticket: "R-02", word: "amber" }],
  ]);
  const outputs = parsed.transcript
    .filter(({ type }) => type === "tool_result")
    .map(({ output }) => output);
  expect(outputs.slice(0, 3)).toEqual([READY, "amber", BLOCKED]);
  expect(outputs[3]).toContain("no response matches");
  expect(parsed.finalText).toContain(BLOCKED);
  expect(mcpLog?.trim().split("\n")).toHaveLength(3);
  expect(sdk).toMatchObject({
    mockSawKey: false,
    rawMcpErrors: [undefined, true, true],
    keySeenAtImport: undefined,
    created: {
      tools: [
        "read",
        "edit",
        "delete",
        "grep",
        "glob",
        "ls",
        "shell",
        "task",
        "mcp",
      ],
      mcpServers: {
        "river-desk": {
          type: "stdio",
          env: { CALLS_LOG: started.staged.log, DISCOVERY_TURN: "0" },
        },
      },
    },
  });
  expect(fs.readFileSync(started.staged.log, "utf8")).toContain(
    '"ready":"river-desk"',
  );
  expect(parsed.loaded.mcpServers).toBeNull();
});

test("swapping exact reply pairs between sequential lookups contradicts admission order", async () => {
  const { parsed, started } = await exercise(REPEAT);
  const swapped = parsed.transcript
    .filter(({ type, kind }) => type === "tool_result" && kind === "mcp")
    .slice(0, 2)
    .map(({ output, isError }) => ({ output, isError }))
    .reverse();
  const transcript = parsed.transcript.map((event) =>
    event.type === "tool_result" && event.kind === "mcp"
      ? { ...event, ...swapped.shift() }
      : event,
  );
  expect([...failedCalls(transcript)]).toEqual([0, 3]);
  const altered = { ...parsed, transcript };
  const checked = check(altered, started);
  expect(checked.parsed).toBe(altered);
  expect(checked.mcpProblems).toEqual([
    expect.stringMatching(/river-desk\.lookup:.*admission order/),
  ]);
  expect(
    check(altered, started, { capabilities: cursor.capabilities }).mcpProblems,
  ).toEqual([]);
});

test("overlapping lookups may be admitted in reverse start and result order", async () => {
  const { parsed, mcpLog, mcpProblems } = await exercise("mcp:overlap");
  expect(parsed.error).toBeNull();
  expect(
    parsed.transcript.flatMap(({ kind, type, callId, output, isError }) =>
      kind === "mcp" ? [[type, callId, output, isError]] : [],
    ),
  ).toEqual([
    ["tool_call", "0:1", undefined, undefined],
    ["tool_call", "0:2", undefined, undefined],
    ["tool_result", "0:1", BLOCKED, true],
    ["tool_result", "0:2", READY, false],
  ]);
  expect(mcpLog).toMatch(/"text":"ready R-01".*\n.*"text":"blocked R-01"/);
  expect(mcpProblems).toEqual([]);
});

test.each(["input", "output", "error"])(
  "corrupting projected %s contradicts the staged reply",
  async (field) => {
    const { parsed, mcpProblems } = await exercise(`mcp:repeat:${field}`);
    expect(parsed.error).toBeNull();
    expect(mcpProblems).toEqual([
      expect.stringMatching(/river-desk\.lookup: inputs or replies differ/),
    ]);
  },
);

const CORRUPTIONS =
  "missing no-bit bad-text null-block ambiguous image completion-input outer-error unpaired foreign".split(
    " ",
  );

test.each(CORRUPTIONS)(
  "%s is not usable Cursor MCP evidence",
  async (field) => {
    const { parsed, mcpLog } = await exercise(`mcp:single:${field}`);
    expect(parsed.error).toBe(BAD_STREAM);
    expect(mcpLog?.trim()).not.toBe("");
  },
);

test("the observed text blocks are joined without a separator", async () => {
  const { parsed, mcpProblems } = await exercise("mcp:single:split");
  expect(parsed.error).toBeNull();
  expect(
    parsed.transcript.find(({ type }) => type === "tool_result")?.output,
  ).toBe(READY);
  expect(mcpProblems).toEqual([]);
});

const isMcpFrame = (frame: CursorFrame): boolean =>
  frame.type === "event" && "kind" in frame.event && frame.event.kind === "mcp";

test.each([
  "mcp",
  "River-desk.lookup",
  "river__desk.lookup",
  "river-desk.lookup.more",
])("the private wire rejects noncanonical MCP name %s", async (name) => {
  const { frames } = await exercise(SINGLE);
  const changed = frames.map((frame) =>
    isMcpFrame(frame) && frame.type === "event"
      ? { ...frame, event: { ...frame.event, name } }
      : frame,
  );
  expect(parseCursor(lines(...changed)).error).toBe(BAD_STREAM);
});

test("a well-shaped foreign provider on the private wire still contradicts discovery", async () => {
  const { frames, started } = await exercise(SINGLE);
  const changed = frames.map((frame) =>
    isMcpFrame(frame) && frame.type === "event"
      ? { ...frame, event: { ...frame.event, name: "foreign.lookup" } }
      : frame,
  );
  const parsed = parseCursor(lines(...changed));
  expect(parsed.error).toBeNull();
  const { mcpProblems } = check(parsed, started);
  expect(mcpProblems.join(" ")).toMatch(
    /foreign\.lookup: the stream shows 1, the log 0/,
  );
});

test("the strict comparison cannot use a result with incomplete evidence", async () => {
  const { parsed, started, mcpProblems } = await exercise(SINGLE, {
    responses: [{ text: `START_${"X".repeat(45000)}_END` }],
  });
  expect(mcpProblems).toEqual([]);
  for (const field of ["truncated", "isError", "output"]) {
    const transcript = parsed.transcript.map((event) => {
      if (event.type !== "tool_result") return event;
      const damaged = { ...event };
      if (field === "truncated") damaged.truncated = true;
      else Reflect.deleteProperty(damaged, field);
      return damaged;
    });
    expect(check({ ...parsed, transcript }, started).mcpProblems).toEqual([
      expect.stringMatching(/river-desk\.lookup: inputs or replies differ/),
    ]);
  }
});

test.each(["home", "config", "workspace"] as const)(
  "conflicting MCP settings in %s are refused before loading the SDK",
  async (conflict) => {
    const { load, parsed, marker, started } = await exercise(REPEAT, {
      conflict,
    });
    expect(load).not.toHaveBeenCalled();
    expect(parsed.error).toMatch(/conflicting.*mcp\.json/i);
    expect(fs.existsSync(marker)).toBe(false);
    expect(fs.readFileSync(started.staged.log, "utf8")).toBe("");
  },
);
