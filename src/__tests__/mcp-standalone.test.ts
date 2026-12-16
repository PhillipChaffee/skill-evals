import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { expect, onTestFinished, test } from "vitest";
import {
  parseResponse,
  readContracts,
  readServer,
} from "../mcp/mock-server.js";
import { stageMcp } from "../mcp/stage.js";
import { sandbox } from "../testing/sandbox.js";

const CONTRACT = { description: "Read one issue.", inputSchema: {} };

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
