import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";
import { expect, test, vi } from "vitest";
import { finishJournal } from "./mcp/journal.js";
import { nextReply, readServer, serve } from "./mcp/mock-server.js";
import type { McpCatalog, McpResponse } from "./mcp/types.js";
import { sandbox } from "./testing/sandbox.js";

const SERVER = "gitlab-user";
const TOOL = "get_pipeline";
const NO_MATCH = "no response matches";
const REPLIES = "replies.json";
const UNFRAMED = "missing trailing newline";
const T1 = "2026-01-01T00:00:01Z";
const T2 = "2026-01-01T00:00:02.500Z";
const T_LATE = "2026-01-01T00:00:09Z";
const CONTRACT = {
  description: "Get details of a pipeline.",
  inputSchema: {
    type: "object",
    properties: { pipeline_id: { type: "string" } },
  },
};
const MOCK_SERVER = path.resolve(import.meta.dirname, "mcp/mock-server.ts");

const makeCatalog = (sequence: readonly McpResponse[]): McpCatalog => ({
  servers: [SERVER],
  directories: { [SERVER]: "_shared/mcp/gitlab-user" },
  tools: { [SERVER]: { [TOOL]: { ...CONTRACT, sequence } } },
});
const jl = (value: unknown): string => `${JSON.stringify(value)}\n`;
const callMsg = (tool: string, args: Record<string, unknown>) =>
  jl({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: tool, arguments: args },
  });
const claim = (id: string, input: unknown = { pipeline_id: "9201" }, at = T1) =>
  jl({ claim: id, server: SERVER, tool: TOOL, input, at });
const done = (id: string, text: string, isError = false) =>
  jl({ done: id, response: { text, isError } });
const rawClaim = (overrides: Record<string, unknown>) =>
  jl({
    claim: "c1",
    server: SERVER,
    tool: TOOL,
    input: {},
    at: T1,
    ...overrides,
  });
const BARE = jl({
  server: SERVER,
  tool: TOOL,
  input: {},
  response: { text: "running", isError: false },
  at: T1,
});

/**
 * Spawns one Node child running the standalone server and issues one tool call.
 * @param args - `[serverName, serverDir, repliesFile]`.
 * @param call - Tool name and arguments object.
 * @param call.tool - Tool name.
 * @param call.input - Arguments object.
 * @param log - Shared `CALLS_LOG` path.
 * @returns The text and error flag returned by `tools/call`.
 */
function runChild(
  args: [string, string, string],
  call: { tool: string; input: Record<string, unknown> },
  log: string,
): Promise<{ text: string; isError: boolean }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [MOCK_SERVER, ...args], {
      env: { ...process.env, CALLS_LOG: log },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.setEncoding("utf8").on("data", (c: string) => {
      out += c;
    });
    child.stderr.setEncoding("utf8").on("data", (c: string) => {
      err += c;
    });
    child.on("error", reject).on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`child exited ${String(code)}: ${err}`));
        return;
      }
      const r = JSON.parse(out.trim().split("\n")[0] ?? "") as {
        result: { content: { text: string }[]; isError?: boolean };
      };
      resolve({
        text: r.result.content[0]?.text ?? "",
        isError: r.result.isError === true,
      });
    });
    child.stdin.end(callMsg(call.tool, call.input));
  });
}

/**
 * Sends one `tools/call` for `TOOL` to an in-process server backed by `log`.
 * @param spec - Loaded server specification.
 * @param log - `CALLS_LOG` file path.
 * @returns Completion promise and output stream.
 */
function sendOne(spec: ReturnType<typeof readServer>, log: string) {
  const input = new PassThrough();
  const output = new PassThrough();
  const settled = serve(spec, { input, output }, log);
  input.end(callMsg(TOOL, {}));
  return { settled, output };
}

test("only the head can match", () => {
  const q: McpResponse[] = [
    { when: { id: "^1$" }, text: "failed", isError: true },
    { when: { id: "^2$" }, text: "{{who}}" },
  ];
  const steps: [
    McpResponse[],
    number,
    Record<string, unknown>,
    string,
    boolean,
    number,
  ][] = [
    [q, 0, { id: "2" }, NO_MATCH, true, 0],
    [q, 0, { id: "1" }, "failed", true, 1],
    [q, 1, { id: "2" }, 'missing argument "who"', true, 2],
    [q, 2, { id: "1" }, NO_MATCH, true, 2],
    [[], 0, {}, NO_MATCH, true, 0],
  ];
  for (const [seq, idx, args, text, isError, next] of steps) {
    expect(nextReply(seq, idx, args)).toEqual({
      answer: { text, isError },
      next,
    });
  }
});

test("two clients share two slots across separate processes and multi-server calls stay isolated", async () => {
  const box = sandbox();
  box.write(`servers/${SERVER}/${TOOL}.json`, CONTRACT);
  box.write(`servers/${SERVER}/get_job.json`, CONTRACT);
  box.write("servers/chat/post.json", CONTRACT);
  const replies = box.write(REPLIES, {
    mcpResponses: {
      [`${SERVER}.${TOOL}`]: [{ text: "running" }, { text: "success" }],
      [`${SERVER}.get_job`]: [{ text: "j1" }],
      "chat.post": [{ text: "c1" }],
    },
  });
  const gDir = path.join(box.root, `servers/${SERVER}`);
  const cDir = path.join(box.root, "servers/chat");
  const log = box.write("calls.log", "");
  const args: [string, string, string] = [SERVER, gDir, replies];
  const call = { tool: TOOL, input: { pipeline_id: "9201" } };

  const [a, b, job, chat] = await Promise.all([
    runChild(args, call, log),
    runChild(args, call, log),
    runChild(args, { tool: "get_job", input: {} }, log),
    runChild(["chat", cDir, replies], { tool: "post", input: {} }, log),
  ]);
  expect([a.text, b.text].sort()).toEqual(["running", "success"]);
  expect([job.text, chat.text]).toEqual(["j1", "c1"]);
  expect(await runChild(args, call, log)).toEqual({
    text: NO_MATCH,
    isError: true,
  });

  const catalog: McpCatalog = {
    servers: ["chat", SERVER],
    directories: { chat: "servers/chat", [SERVER]: `servers/${SERVER}` },
    tools: {
      chat: { post: { ...CONTRACT, sequence: [{ text: "c1" }] } },
      [SERVER]: {
        [TOOL]: {
          ...CONTRACT,
          sequence: [{ text: "running" }, { text: "success" }],
        },
        get_job: { ...CONTRACT, sequence: [{ text: "j1" }] },
      },
    },
  };
  const fin = finishJournal(fs.readFileSync(log, "utf8"), catalog);
  expect(fin.problems).toEqual([]);
  expect(
    fin.calls.filter((c) => c.tool === TOOL).map((c) => c.response),
  ).toEqual([
    { text: "running", isError: false },
    { text: "success", isError: false },
    { text: NO_MATCH, isError: true },
  ]);
});

test("journal writes fail on short write and reject corrupt prefixes while folding unanswered earlier claims", async () => {
  const box = sandbox();
  box.write(`servers/${SERVER}/${TOOL}.json`, CONTRACT);
  const replies = box.write(REPLIES, {
    mcpResponses: {
      [`${SERVER}.${TOOL}`]: [{ text: "running" }, { text: "success" }],
    },
  });
  const spec = readServer(
    SERVER,
    path.join(box.root, `servers/${SERVER}`),
    replies,
  );

  const writeSpy = vi.spyOn(fs, "writeSync").mockReturnValueOnce(5);
  await expect(
    sendOne(spec, box.write("short.log", "")).settled,
  ).rejects.toThrow(/short write/);
  writeSpy.mockRestore();

  for (const [name, content, pattern] of [
    ["bare.log", BARE, /corrupt call log/],
    ["orphan.log", done("ghost", "running"), /unexpected completion/],
    ["dup.log", claim("c1") + claim("c1"), /duplicate claim/],
  ] as [string, string, RegExp][]) {
    await expect(
      sendOne(spec, box.write(name, content)).settled,
    ).rejects.toThrow(pattern);
  }

  const readSpy = vi.spyOn(fs, "readFileSync").mockReturnValueOnce("");
  await expect(
    sendOne(spec, box.write("empty-read.log", "")).settled,
  ).rejects.toThrow(/missing claim/);
  readSpy.mockRestore();

  const pending = sendOne(
    spec,
    box.write("pending.log", claim("c0", {}, T_LATE)),
  );
  await pending.settled;
  const r = JSON.parse(String(pending.output.read())) as {
    result: { content: { text: string }[] };
  };
  expect(r.result.content[0]?.text).toBe("success");
});

test("finishJournal accepts empty logs, reversed completions, and file-order replay regardless of timestamps", () => {
  const catalog = makeCatalog([{ text: "running" }, { text: "success" }]);
  expect(finishJournal("", catalog)).toEqual({ calls: [], problems: [] });
  const rev =
    claim("c1", { pipeline_id: "9201" }, T_LATE) +
    claim("c2", { pipeline_id: "9201" }, T1) +
    done("c2", "success") +
    done("c1", "running");
  const fin = finishJournal(rev, catalog);
  expect(fin.problems).toEqual([]);
  expect(fin.calls.map((c) => [c.response.text, c.at])).toEqual([
    ["running", T_LATE],
    ["success", T1],
  ]);
  const mixed =
    claim("a", [], T1) +
    done("a", NO_MATCH, true) +
    claim("b", { id: "1" }, T2) +
    done("b", "failed", true) +
    claim("c", { id: "2" }, T2) +
    done("c", 'missing argument "who"', true);
  const replayed = finishJournal(
    mixed,
    makeCatalog([
      { when: { id: "^1$" }, text: "failed", isError: true },
      { when: { id: "^2$" }, text: "{{who}}" },
    ]),
  );
  expect(replayed.problems).toEqual([]);
  expect(replayed.calls.map((one) => one.input)).toEqual([
    [],
    { id: "1" },
    { id: "2" },
  ]);
});

test("finishJournal rejects incomplete, duplicate, orphaned, contradictory, bare McpCall, and unframed records", () => {
  const catalog = makeCatalog([{ text: "running" }, { text: "success" }]);
  const c1 = claim("c1");
  const d1 = done("c1", "running");
  const valid = c1 + d1;

  const incRes = finishJournal(valid + claim("c2"), catalog);
  expect(incRes.problems[0]).toMatch(/incomplete admission.*"c2"/);
  expect(incRes.calls.map((one) => one.response.text)).toEqual(["running"]);

  for (const [raw, pattern] of [
    [c1 + c1 + d1, /duplicate admission/],
    [c1 + d1 + d1, /duplicate completion/],
    [done("ghost", "running"), /unknown claim/],
    [d1 + c1, /unknown claim/],
    [c1 + done("c1", "success"), /contradictory response/],
    [c1 + done("c1", "running", true), /contradictory response/],
    [c1.slice(0, -1), new RegExp(UNFRAMED)],
  ] as [string, RegExp][]) {
    const res = finishJournal(raw, catalog);
    expect(res.problems[0], raw).toMatch(pattern);
    expect(res.calls, raw).toEqual([]);
  }

  const bareRes = finishJournal(BARE + valid, catalog);
  expect(bareRes.problems).toEqual(["journal line 1: unexpected record shape"]);
  expect(bareRes.calls.map((one) => one.response.text)).toEqual(["running"]);

  for (const tail of [
    '{"claim":"c2"',
    claim("c2").slice(0, -1),
    claim("c2") + done("c2", "success").slice(0, -1),
  ]) {
    const res = finishJournal(valid + tail, catalog);
    expect(
      res.problems.some((p) => p.includes(UNFRAMED)),
      tail,
    ).toBe(true);
    expect(
      res.calls.map((one) => one.response.text),
      tail,
    ).toEqual(["running"]);
  }
});

test("finishJournal rejects blank lines, malformed shapes, unparseable timestamps, and unknown tools", () => {
  const catalog = makeCatalog([{ text: "running" }]);
  const cases = [
    "\n",
    "not json\n",
    "[]\n",
    rawClaim({ at: "not-a-date" }),
    rawClaim({ at: "2026-99-99T00:00:00Z" }),
    rawClaim({ at: "123" }),
    rawClaim({ claim: "" }),
    jl({ claim: "c1", server: SERVER, tool: TOOL, at: T1 }),
    jl({ done: "c1", response: { text: "ok", isError: "no" } }),
    jl({ done: "c1", response: { text: "ok", isError: false, extra: 1 } }),
    rawClaim({ server: "missing" }) + done("c1", "running"),
    rawClaim({ tool: "constructor" }) + done("c1", "running"),
  ];
  for (const raw of cases) {
    const res = finishJournal(raw, catalog);
    expect(res.problems.length, raw).toBeGreaterThan(0);
    expect(res.calls, raw).toEqual([]);
  }
});
