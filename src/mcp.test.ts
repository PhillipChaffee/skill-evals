import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";
import { expect, test, vi } from "vitest";
import { finishJournal } from "./mcp/journal.js";
import {
  PROTOCOL_VERSIONS,
  handleLine,
  main,
  nextReply,
  parseResponse,
  readContracts,
  readServer,
  serve,
} from "./mcp/mock-server.js";
import type { McpCatalog, McpResponse } from "./mcp/types.js";
import { sandbox } from "./testing/sandbox.js";

const SERVER = "tracker";
const GET = "get_issue";
const ID7 = "SHOP-7";
const RPC = "2.0";
const CART = "SHOP-7: Cart empties on login.";
const NO_MATCH = "no response matches";
const CONTRACT = {
  description: "Read one issue.",
  inputSchema: { type: "object", properties: { id: { type: "string" } } },
};

const req = (id: number, method: string, params?: unknown) => ({
  jsonrpc: RPC,
  id,
  method,
  ...(params !== undefined && { params }),
});
const callReq = (id: number, name: string, args?: unknown) =>
  req(id, "tools/call", {
    name,
    ...(args !== undefined && { arguments: args }),
  });
const ok = (text: string, isError?: boolean) => ({
  content: [{ type: "text", text }],
  ...(isError && { isError }),
});
const linesOf = (raw: string) =>
  raw
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);

/**
 * Starts a server on two pipes to send JSON-RPC messages and read replies.
 * @param dir - Directory holding schema-only tool files.
 * @param opts - Optional replies file and `CALLS_LOG` path.
 * @param opts.replies - Optional `case.json` or `replies.json` path.
 * @param opts.log - Optional `CALLS_LOG` path.
 * @returns The loaded spec and a `send` helper returning all replies.
 */
function piped(dir: string, opts: { replies?: string; log?: string } = {}) {
  const input = new PassThrough();
  const output = new PassThrough();
  const chunks: string[] = [];
  output.setEncoding("utf8").on("data", (c: string) => chunks.push(c));
  const spec = readServer(SERVER, dir, opts.replies);
  const done = serve(spec, { input, output }, opts.log);
  return {
    spec,
    async send(...messages: unknown[]) {
      for (const m of messages) {
        input.write(`${typeof m === "string" ? m : JSON.stringify(m)}\n`);
      }
      input.end();
      await done;
      const raw = chunks.join("");
      return raw.trim() === "" ? [] : linesOf(raw);
    },
  };
}

/**
 * Plants a schema-only `tracker` server and a multi-server case file.
 * @param box - The sandbox.
 * @param seq - Optional reply sequence for `tracker.get_issue`.
 * @returns Server directory and case JSON path.
 */
function plant(
  box: ReturnType<typeof sandbox>,
  seq: McpResponse[] = [
    { when: { id: "^SHOP-7$" }, text: "{{id}}: Cart empties on login." },
    {
      when: { id: "^SHOP-9999$" },
      text: "no such issue: {{id}}",
      isError: true,
    },
    { when: { id: "^SHOP-" }, text: "{{id}} then {{who}}" },
  ],
): { dir: string; replies: string } {
  box.write("servers/tracker/fallback.json", {
    description: "Always.",
    inputSchema: {},
  });
  box.write(`servers/tracker/${GET}.json`, CONTRACT);
  const replies = box.write("case.json", {
    mcp: ["./servers/tracker"],
    mcpResponses: {
      "tracker.fallback": [{ text: "always" }],
      "tracker.get_issue": seq,
      "other.ignored": [{ text: "other server" }],
    },
    checks: [],
  });
  return { dir: path.join(box.root, "servers/tracker"), replies };
}

test("answers tools/list and templated tools/call over a pipe and logs journal pairs", async () => {
  const box = sandbox();
  const { dir, replies: file } = plant(box);
  const log = path.join(box.root, "calls.log");
  const srv = piped(dir, { replies: file, log });
  const got = await srv.send(
    req(1, "initialize", { protocolVersion: "2025-03-26" }),
    { jsonrpc: RPC, method: "notifications/initialized" },
    req(2, "tools/list"),
    callReq(3, GET, { id: ID7 }),
    req(4, "ping"),
  );
  expect(got.map((r) => r["id"])).toEqual([1, 2, 3, 4]);
  expect(got[0]?.["result"]).toMatchObject({
    protocolVersion: "2025-03-26",
    capabilities: { tools: {} },
  });
  expect(got[1]?.["result"]).toEqual({
    tools: [
      { name: "fallback", description: "Always.", inputSchema: {} },
      { name: GET, ...CONTRACT },
    ],
  });
  expect(got[2]?.["result"]).toEqual(ok(CART));
  expect(got[3]?.["result"]).toEqual({});
  const cat: McpCatalog = {
    servers: [SERVER],
    directories: { [SERVER]: "servers/tracker" },
    tools: { [SERVER]: srv.spec.tools },
  };
  const fin = finishJournal(fs.readFileSync(log, "utf8"), cat);
  expect(fin.problems).toEqual([]);
  expect(fin.calls).toMatchObject([
    {
      server: SERVER,
      tool: GET,
      input: { id: ID7 },
      response: { text: CART, isError: false },
    },
  ]);
});

test("initialize answers a known requested version, else the latest", async () => {
  const { dir } = plant(sandbox());
  const ask = async (params?: unknown) =>
    (await piped(dir).send(req(1, "initialize", params)))[0]?.["result"];
  expect(await ask({ protocolVersion: "2024-11-05" })).toMatchObject({
    protocolVersion: "2024-11-05",
  });
  const latest = { protocolVersion: PROTOCOL_VERSIONS[0] };
  expect(await ask({ protocolVersion: "2031-01-01" })).toMatchObject(latest);
  expect(await ask()).toMatchObject(latest);
});

test("unknown methods, bad messages, notifications, and non-advancing calls follow JSON-RPC rules", async () => {
  const { dir, replies: file } = plant(sandbox(), [{ text: "only" }]);
  const got = await piped(dir, { replies: file }).send(
    req(1, "resources/list"),
    { jsonrpc: RPC, method: "notifications/whatever" },
    "not json",
    "[1]",
    { jsonrpc: RPC, id: 2, method: 7 },
    { jsonrpc: RPC, method: 7 },
    { jsonrpc: RPC, method: "ping" },
    { jsonrpc: RPC, method: "tools/call", params: { name: GET } },
    { jsonrpc: RPC, id: null, method: "ping" },
    callReq(6, "fallback"),
    { jsonrpc: RPC, id: 3, result: {} },
    "",
    callReq(4, "no_such_tool", {}),
    callReq(5, GET, []),
  );
  const codes = got.map(
    (r) => (r["error"] as { code: number } | undefined)?.code,
  );
  expect(codes).toEqual([
    -32601,
    -32700,
    -32600,
    -32600,
    -32600,
    -32600,
    undefined,
    -32602,
    undefined,
  ]);
  expect(got[6]?.["result"]).toEqual(ok("always"));
  expect(got[7]?.["error"]).toMatchObject({ message: "unknown tool" });
  expect(got[8]?.["result"]).toEqual(ok("only"));
  expect(
    handleLine(readServer(SERVER, dir, file), JSON.stringify(req(1, "ping"))),
  ).toEqual({ jsonrpc: RPC, id: 1, result: {} });
});

test("nextReply checks only the head, fills typed placeholders, and ignores inherited properties", async () => {
  const miss: McpResponse[] = [
    { when: { id: "^SHOP-" }, text: "{{id}} then {{who}}" },
  ];
  const cases: [
    McpResponse[],
    Record<string, unknown>,
    string,
    boolean,
    number,
  ][] = [
    [miss, { id: "SHOP-1" }, 'missing argument "who"', true, 1],
    [
      [{ text: "{{a}} {{b}} {{a}}" }],
      { b: 1 },
      'missing argument "a", "a"',
      true,
      1,
    ],
    [miss, { id: "SHOP-1", who: "me" }, "SHOP-1 then me", false, 1],
    [miss, {}, NO_MATCH, true, 0],
    [miss, { id: "OTHER-1" }, NO_MATCH, true, 0],
    [
      [{ when: { n: "^5$" }, text: "{{n}} {{o}} {{b}}" }],
      { n: 5, o: { a: 1 }, b: true },
      '5 {"a":1} true',
      false,
      1,
    ],
    [[{ text: "{{toString}}" }], {}, 'missing argument "toString"', true, 1],
    [[{ when: { constructor: "." }, text: "t" }], {}, NO_MATCH, true, 0],
  ];
  for (const [seq, args, text, isError, next] of cases) {
    expect(nextReply(seq, 0, args)).toEqual({
      answer: { text, isError },
      next,
    });
  }
  const { dir, replies: file } = plant(sandbox(), [
    {
      when: { id: "^SHOP-9999$" },
      text: "no such issue: {{id}}",
      isError: true,
    },
    { when: { id: "^SHOP-" }, text: "later {{id}}" },
  ]);
  const got = await piped(dir, { replies: file }).send(
    callReq(1, GET, { id: "SHOP-1" }),
    callReq(2, GET, { id: "SHOP-9999" }),
    callReq(3, GET, { id: "SHOP-1" }),
  );
  expect(got.map((r) => r["result"])).toEqual([
    ok(NO_MATCH, true),
    ok("no such issue: SHOP-9999", true),
    ok("later SHOP-1"),
  ]);
});

test("main validates arguments and serves schema-only dirs with or without a case-json file", async () => {
  const { dir, replies: file } = plant(sandbox(), [
    { text: "first" },
    { text: "second" },
  ]);
  const usage = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  expect(await main([], {})).toBe(2);
  expect(await main([SERVER, dir, file, "extra"], {})).toBe(2);
  expect(usage).toHaveBeenCalledWith(
    "usage: server <name> <directory> [case-json]\n",
  );
  usage.mockRestore();
  const runMain = async (argv: string[]) => {
    const input = new PassThrough();
    const output = new PassThrough();
    const served = main(argv, {}, { input, output });
    input.write(`${JSON.stringify(callReq(1, GET))}\n`);
    input.end(`${JSON.stringify(callReq(2, GET))}\n`);
    expect(await served).toBe(0);
    return linesOf(String(output.read())).map((r) => r["result"]);
  };
  expect(await runMain([SERVER, dir])).toEqual([
    ok(NO_MATCH, true),
    ok(NO_MATCH, true),
  ]);
  expect(await runMain([SERVER, dir, file])).toEqual([
    ok("first"),
    ok("second"),
  ]);
});

test("shared contract and response validators reject legacy and malformed inputs", () => {
  const box = sandbox();
  const load = (sub: string) =>
    readContracts(path.join(box.root, sub), { where: sub, server: SERVER });
  fs.mkdirSync(path.join(box.root, "empty"));
  expect(() => load("empty")).toThrow(/holds no tool files/);
  box.write("bad/BadName.json", CONTRACT);
  expect(() => load("bad")).toThrow(/only regular files/);
  fs.mkdirSync(path.join(box.root, "linked"));
  fs.symlinkSync(
    box.write("target.json", CONTRACT),
    path.join(box.root, "linked/get.json"),
  );
  expect(() => load("linked")).toThrow(/links are not followed/);
  const badContracts: [unknown, RegExp][] = [
    ["{bad", /bad-c\/t\.json:/],
    [[], /must be an object/],
    [
      { ...CONTRACT, responses: [{ text: "x" }] },
      /mcpResponses\["tracker\.t"\]/,
    ],
    [{ ...CONTRACT, extra: 1 }, /unknown key "extra"/],
    [{ description: 1, inputSchema: {} }, /"description" must be a string/],
    [{ description: "d", inputSchema: [] }, /"inputSchema" must be an object/],
  ];
  for (const [content, pattern] of badContracts) {
    box.write("bad-c/t.json", content);
    expect(() => load("bad-c")).toThrow(pattern);
  }
  const badResponses: [unknown, RegExp][] = [
    [1, /must be an object/],
    [{ text: "x", times: 2 }, /unknown key "times"/],
    [{ text: 5 }, /"text" must be a string/],
    [{ text: "x", isError: "yes" }, /true or false/],
    [{ text: "x", when: [] }, /"when" must be an object/],
    [{ text: "x", when: { a: 1 } }, /as a string/],
    [{ text: "x", when: { a: "[" } }, /not a regular expression/],
  ];
  for (const [entry, pattern] of badResponses) {
    expect(() => parseResponse(entry, "r")).toThrow(pattern);
  }
});

test("readServer validates replies files and neutral staged script runs standalone and via symlink", () => {
  const box = sandbox();
  const { dir, replies: file } = plant(box, [{ text: "one" }, { text: "two" }]);
  const badFiles: [unknown, RegExp][] = [
    ["{", /bad\.json:/],
    [[], /must be an object/],
    [{ mcpResponses: [] }, /"mcpResponses" must be an object/],
    [{ mcpResponses: { "tracker.nope": [] } }, /names no tool/],
    [{ mcpResponses: { "tracker.get_issue": {} } }, /must be a list/],
  ];
  for (const [i, [content, pattern]] of badFiles.entries()) {
    expect(() =>
      readServer(
        SERVER,
        dir,
        box.write(i === 0 ? "bad.json" : `f${String(i)}.json`, content),
      ),
    ).toThrow(pattern);
  }
  expect(
    readServer(SERVER, dir, box.write("plain.json", { checks: [] })).tools[GET]
      ?.sequence,
  ).toEqual([]);
  const src = fs.readFileSync(
    path.resolve(import.meta.dirname, "mcp/mock-server.ts"),
    "utf8",
  );
  const neutral = src
    .replace(/^#!.*\n/, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^[ \t]*\/\/.*\n/gm, "")
    .replace(/\n\s*\n/g, "\n");
  expect(neutral).not.toMatch(/mock|skill-evals|^#!/im);
  expect(neutral).not.toContain("//");
  const staged = box.write("svc/server.mts", neutral);
  const shim = path.join(box.root, "shim.mts");
  fs.symlinkSync(staged, shim);
  const payload = `${JSON.stringify(callReq(1, GET))}\n${JSON.stringify(callReq(2, GET))}\n`;
  const ran = spawnSync(process.execPath, [shim, SERVER, dir, file], {
    input: payload,
    encoding: "utf8",
  });
  expect(ran.status, ran.stderr).toBe(0);
  expect(linesOf(ran.stdout).map((r) => r["result"])).toEqual([
    ok("one"),
    ok("two"),
  ]);
  const badArgv = spawnSync(
    process.execPath,
    [
      "-e",
      `process.argv[1] = "/no/such/entry"; await import(${JSON.stringify(staged)});`,
    ],
    { encoding: "utf8" },
  );
  expect(badArgv.status, badArgv.stderr).toBe(0);
});
