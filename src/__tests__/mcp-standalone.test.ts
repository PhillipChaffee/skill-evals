import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { PassThrough, Writable } from "node:stream";
import { expect, onTestFinished, test, vi } from "vitest";
import { finishJournal } from "../mcp/journal.js";
import { parseResponse, readContracts, readServer } from "../mcp/contracts.js";
import { serve } from "../mcp/server.js";
import { stageMcp } from "../mcp/stage.js";
import type { McpCatalog, McpServerEntry } from "../mcp/types.js";
import { sandbox } from "../testing/sandbox.js";

const CONTRACT = { description: "Read one issue.", inputSchema: {} };
const TRACKER = "tracker";
const OTHER = "other";
const RPC = "2.0";
const INIT = "initialize";
const LIST = "tools/list";
const init = { jsonrpc: RPC, id: 0, method: INIT };
const list = { jsonrpc: RPC, id: "list", method: LIST };
const pair = [init, list];
const catalog: McpCatalog = {
  servers: [TRACKER, OTHER],
  directories: { tracker: TRACKER, other: OTHER },
  tools: {
    tracker: {
      get_issue: { ...CONTRACT, sequence: [] },
      zeta: { ...CONTRACT, sequence: [] },
    },
    other: { check: { ...CONTRACT, sequence: [] } },
  },
};

const requestLines = (messages: readonly unknown[]) =>
  messages.map((message) => `${JSON.stringify(message)}\n`);

/**
 * Starts one staged connection, then closes its stdin.
 * @param server - The command and environment installed by staging.
 * @param messages - JSON-RPC messages for this one connection.
 * @param env - Extra environment for this child only.
 * @returns The raw JSON-RPC replies written to stdout.
 */
function exchange(
  server: McpServerEntry,
  messages: readonly unknown[],
  env: NodeJS.ProcessEnv = { ...server.env, DISCOVERY_TURN: "0" },
): string {
  const ran = spawnSync(server.command, server.args, {
    input: requestLines(messages).join(""),
    encoding: "utf8",
    env,
  });
  expect(ran.status, ran.stderr).toBe(0);
  return ran.stdout;
}

/**
 * Creates a fresh private journal and both servers for one test.
 * @returns The staged tracker, other server, and a reader for their shared log.
 */
function setupDiscovery() {
  const staged = stageMcp(catalog);
  onTestFinished(staged.dispose);
  const [tracker, other] = staged.servers;
  if (tracker === undefined || other === undefined) {
    throw new Error("Missing staged servers");
  }
  const raw = () => fs.readFileSync(staged.log, "utf8");
  return {
    tracker,
    other,
    raw,
    receipts: () => raw().split("\n").filter(Boolean),
  };
}

test.each([
  ["spawn only", [[]]],
  ["list before init", [[list, init]]],
  ["notification init", [[{ jsonrpc: RPC, method: INIT }, list]]],
  ["notification list", [[init, { jsonrpc: RPC, method: LIST }]]],
  ["error init", [[{ ...init, id: null }, list]]],
  ["error list", [[init, { ...list, id: null }]]],
  ["wrong version in init", [[{ ...init, jsonrpc: "1.0" }, list]]],
  ["missing version in list", [[init, { ...list, jsonrpc: undefined }]]],
  ["boolean init ID", [[{ ...init, id: true }, list]]],
  ["object list ID", [[init, { ...list, id: {} }]]],
  ["invalid params shape", [[{ ...init, params: "bad" }, list]]],
  ["separate connections", [[init], [list]]],
] as const)("does not record discovery for %s", (_description, connections) => {
  const { tracker, receipts } = setupDiscovery();
  for (const messages of connections) {
    expect(exchange(tracker, messages)).toBe(
      exchange(tracker, messages, tracker.env),
    );
  }
  expect(receipts()).toHaveLength(0);
});

test("only successful discovery on one connection counts", () => {
  const { tracker, other, raw, receipts } = setupDiscovery();
  exchange(tracker, [
    { ...init, params: { protocolVersion: "2031-01-01" } },
    list,
    list,
  ]);
  expect(receipts()).toHaveLength(1);
  expect(raw()).toBe(
    `${JSON.stringify({ ready: TRACKER, turn: 0, tools: ["get_issue", "zeta"] })}\n`,
  );
  expect(finishJournal(raw(), catalog, [0]).problems).toEqual([
    expect.stringMatching(/other.*turn 0/),
  ]);
  exchange(other, pair);
  expect(finishJournal(raw(), catalog, [0])).toEqual({
    calls: [],
    problems: [],
  });
});

test.each([
  undefined,
  "",
  " -1",
  "-1",
  " 1",
  "1\n",
  "1.5",
  "1e2",
  "0x2",
  "9007199254740992",
])("does not opt into discovery with DISCOVERY_TURN=%j", (turn) => {
  const { tracker, receipts } = setupDiscovery();
  exchange(tracker, pair, { ...tracker.env, DISCOVERY_TURN: turn });
  expect(receipts()).toHaveLength(0);
});

test("discovery turn alone does not opt in", () => {
  const { tracker, receipts } = setupDiscovery();
  exchange(tracker, pair, { DISCOVERY_TURN: "2" });
  expect(receipts()).toHaveLength(0);
});

test.each([
  ["written", undefined],
  ["short journal write", "short write to call log"],
  ["write error", "list write failed"],
  ["closed", "Premature close"],
] as const)(
  "after input EOF, discovery waits for the backpressured list reply: %s",
  async (ending, expectedError) => {
    const log = sandbox().write("calls.log", "");
    const input = new PassThrough();
    const writes: string[] = [];
    type WriteCallback = (error?: Error | null) => void;
    let listWritten: (done: WriteCallback) => void = () => undefined;
    const listStarted = new Promise<WriteCallback>((resolve) => {
      listWritten = resolve;
    });
    const output = new Writable({
      highWaterMark: 1,
      write(chunk: Buffer, _encoding, done: WriteCallback) {
        writes.push(chunk.toString());
        if (writes.length === 1) done();
        else listWritten(done);
      },
    });
    const served = serve(
      { name: TRACKER, tools: {} },
      { input, output },
      { log, discoveryTurn: 2 },
    );
    const settled = vi.fn();
    void served.then(settled, settled);
    input.end(requestLines(pair).join("").trimEnd());
    const complete = await listStarted;
    expect(
      writes.map((one) => (JSON.parse(one) as { id: unknown }).id),
    ).toEqual([0, "list"]);
    expect(output.writableNeedDrain).toBe(true);
    expect(fs.readFileSync(log, "utf8")).toBe("");
    expect(settled).not.toHaveBeenCalled();

    if (ending === "write error") {
      complete(new Error("list write failed"));
    } else if (ending === "closed") {
      output.destroy();
    } else {
      if (ending === "short journal write") {
        const spy = vi.spyOn(fs, "writeSync").mockReturnValueOnce(1);
        onTestFinished(() => {
          spy.mockRestore();
        });
      }
      complete();
    }

    const result = await served.catch((error: unknown) => error);
    expect(String(result)).toContain(expectedError ?? "undefined");
    expect(fs.readFileSync(log, "utf8")).toBe(
      ending === "written" ? '{"ready":"tracker","turn":2,"tools":[]}\n' : "",
    );
  },
);

test("shared contract and response validators reject legacy and malformed inputs", () => {
  const box = sandbox();
  const load = (sub: string) =>
    readContracts(path.join(box.root, sub), { where: sub, server: "tracker" });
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

test("standalone loader validates queue files for the named server", () => {
  const box = sandbox();
  const dir = path.dirname(box.write("tracker/get_issue.json", CONTRACT));
  const cases: [unknown, RegExp][] = [
    ["{", /bad\.json:/],
    [[], /must be an object/],
    [{ mcpResponses: [] }, /"mcpResponses" must be an object/],
    [{ mcpResponses: { "tracker.nope": [] } }, /names no tool/],
    [{ mcpResponses: { "tracker.get_issue": {} } }, /must be a list/],
  ];
  for (const [content, pattern] of cases) {
    const file = box.write("bad.json", content);
    expect(() => readServer("tracker", dir, file)).toThrow(pattern);
  }
  const plain = box.write("plain.json", { checks: [] });
  expect(
    readServer("tracker", dir, plain).tools["get_issue"]?.sequence,
  ).toEqual([]);
});

test("staged script is neutral and runs via a symlink without starting on import", () => {
  const staged = stageMcp({
    servers: ["tracker"],
    directories: { tracker: "tracker" },
    tools: {
      tracker: {
        get_issue: {
          ...CONTRACT,
          sequence: [{ text: "one" }, { text: "two" }],
        },
      },
    },
  });
  onTestFinished(staged.dispose);
  const server = staged.servers[0];
  if (!server) throw new Error("Missing staged server");
  const [script, ...args] = server.args;
  if (!script) throw new Error("Missing staged script");
  expect(fs.readFileSync(script, "utf8")).not.toMatch(
    /mock|skill-evals|^#!|\/\//im,
  );
  const shim = path.join(sandbox().root, "shim.mts");
  fs.symlinkSync(script, shim);
  const input = [1, 2]
    .map((id) =>
      JSON.stringify({
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: { name: "get_issue" },
      }),
    )
    .join("\n");
  const ran = spawnSync(process.execPath, [shim, ...args], {
    input,
    encoding: "utf8",
  });
  expect(ran.status, ran.stderr).toBe(0);
  expect(
    [...ran.stdout.matchAll(/"text":"([^"]+)"/g)].map((match) => match[1]),
  ).toEqual(["one", "two"]);
  const imported = spawnSync(
    process.execPath,
    [
      "-e",
      `process.argv[1] = "/no/such/entry"; await import(${JSON.stringify(script)});`,
    ],
    { encoding: "utf8" },
  );
  expect(imported.status, imported.stderr).toBe(0);
});
