import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { capture, made, FIRST, planted } from "../testing/capture.js";
import { lines } from "../testing/streams.js";

const script = path.resolve(
  import.meta.dirname,
  "../../scripts/capture-streams.sh",
);
const REDACTED = "REDACTED";
const HARMLESS = "a-long-but-harmless-snake-case-identifier-with-dashes";

/**
 * Reads the lines of the script's output.
 * @param text - JSON Lines.
 * @returns Each line, parsed.
 */
const parsed = (text: string): unknown[] =>
  text
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as unknown);

test("the value of a key that is named like a secret becomes REDACTED, and a name that is not one stays", () => {
  const openai = made("sk-", "proj-", "A1b2C3d4E5f6G7h8I9j0K1l2");
  const text = lines(
    { type: "init", ANTHROPIC_API_KEY: openai, apiKeySource: "none" },
    {
      headers: { Authorization: `Bearer ${made("Zx9Qw8Er7Ty6Ui5Op4As3Df2")}` },
    },
    {
      env: { OPENAI_API_KEY: "plain", note: "unrelated" },
      password: "hunter2",
    },
    {
      usage: { input_tokens: 5, max_tokens: 100 },
      token_type: "Bearer",
      tokenCount: "12",
    },
  );
  const ran = capture([planted("keys.jsonl", `${text}\n`)]);
  expect(ran.status, ran.stderr).toBe(0);
  expect(ran.stdout).not.toMatch(/hunter2|"plain"|Zx9Qw8/);
  expect(parsed(ran.stdout)).toEqual([
    { type: "init", ANTHROPIC_API_KEY: REDACTED, apiKeySource: "none" },
    { headers: { Authorization: REDACTED } },
    {
      env: { OPENAI_API_KEY: REDACTED, note: "unrelated" },
      password: REDACTED,
    },
    {
      usage: { input_tokens: 5, max_tokens: 100 },
      token_type: "Bearer",
      tokenCount: "12",
    },
  ]);
});

test("a key written anywhere in a line becomes REDACTED, and a long harmless word stays", () => {
  const openai = made("sk-", "proj-", "A1b2C3d4E5f6G7h8I9j0K1l2");
  const anthropic = made("sk-", "ant-", "o3", "AbCdEf0123456789xyz");
  const github = made("gh", "p_", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4");
  const aws = made("AK", "IA", "ABCDEFGHIJKLMNOP");
  const jwt = made(
    "ey",
    "JhbGciOiJIUzI1NiJ9.",
    "eyJzdWIiOiIxMjM0NTY3ODkwIn0.",
    "c2lnbmF0dXJl",
  );
  const random = made("Zx9Qw8Er7Ty6Ui5Op4As3Df2Gh1Jk0Lq", "Wz");
  const hex =
    "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";
  const text = lines({
    command: `OPENAI_API_KEY=${openai} codex exec 'go' && echo ${github} ${aws}`,
    out: [jwt, random, hex, anthropic, HARMLESS],
  });
  const ran = capture([planted("keys.jsonl", `${text}\n`)]);
  expect(ran.status, ran.stderr).toBe(0);
  expect(parsed(ran.stdout)).toEqual([
    {
      command:
        "OPENAI_API_KEY=REDACTED codex exec 'go' && echo REDACTED REDACTED",
      out: [REDACTED, REDACTED, REDACTED, REDACTED, HARMLESS],
    },
  ]);
});

test("ids are numbered in order, a name is not an id, and numbering goes on after placeholders that are there", () => {
  const first = "0b6a9c1e-1111-4222-8333-444455556666";
  const text = lines(
    {
      type: "a",
      id: first,
      call_id: "call_7f3a",
      model: "model-123",
      modelID: "claude-x-20260101",
    },
    { type: "b", tool_use_id: "toolu_zz9", note: `see ${first} and call_7f3a` },
    { type: "c", id: "read", name: "call_id" },
  );
  const [one, two, three] = capture([planted("ids.jsonl", `${text}\n`)])
    .stdout.trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, string>);
  expect(one).toEqual({
    type: "a",
    id: FIRST,
    call_id: "id-002",
    model: "model-123",
    modelID: "claude-x-20260101",
  });
  expect(two).toEqual({
    type: "b",
    tool_use_id: "id-003",
    note: "see id-001 and id-002",
  });
  expect(three).toEqual({ type: "c", id: "read", name: "call_id" });

  const mixed = lines({ id: "id-007" }, { id: "call_55aa" });
  const out = capture([planted("mixed.jsonl", mixed)]).stdout.split("\n");
  expect(out[1]).toBe('{"id":"id-008"}');
});

test("home and temp directories become /home/u and what follows stays", () => {
  const text = lines({
    cwd: "/tmp/proj-x7k2/src/a.ts",
    home: "/home/someone/.codex/sessions",
    mac: "/Users/someone/work",
    root: "/root/.pi",
    folders: "/var/folders/ab/cdef12/T/skill-run-9/home/.claude",
    again: "/home/u/already",
    plain: "/tmp",
    outside: "/work/kit-9fq1",
  });
  const [out] = capture([planted("paths.jsonl", text)])
    .stdout.trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, string>);
  expect(out).toEqual({
    cwd: "/home/u/src/a.ts",
    home: "/home/u/.codex/sessions",
    mac: "/home/u/work",
    root: "/home/u/.pi",
    folders: "/home/u/home/.claude",
    again: "/home/u/already",
    plain: "/tmp",
    outside: "/work/kit-9fq1",
  });
});

test("the real home directory of the machine is replaced where it is not under /home", () => {
  const home = "/srv/someone-else";
  const ran = spawnSync("bash", [script], {
    encoding: "utf8",
    input: `{"p":"${home}/notes.txt"}\n`,
    env: { ...process.env, HOME: home },
  });
  expect(ran.status, ran.stderr).toBe(0);
  expect(ran.stdout).toBe('{"p":"/home/u/notes.txt"}\n');
});

test("-i rewrites the files, standard input is read when there is no file, and a bad call is refused", () => {
  const a = planted("a.jsonl", lines({ id: "call_a1b2c3" }));
  const dir = path.dirname(a);
  const b = path.join(dir, "b.jsonl");
  fs.writeFileSync(b, lines({ id: "call_a1b2c3" }, { id: "call_z9y8x7" }));
  const ran = capture(["-i", a, b]);
  expect(ran.status, ran.stderr).toBe(0);
  expect(ran.stdout).toBe("");
  expect(fs.readFileSync(a, "utf8")).toBe('{"id":"id-001"}');
  expect(fs.readFileSync(b, "utf8")).toBe('{"id":"id-001"}\n{"id":"id-002"}');
  expect(capture([], lines({ id: "call_a1b2c3" })).stdout).toBe(
    '{"id":"id-001"}',
  );
  expect(capture(["-i"]).status).toBe(2);
  expect(capture([a, b]).status).toBe(2);
  const missing = capture([path.join(dir, "none.jsonl")]);
  expect(missing.status).toBe(2);
  expect(missing.stderr).toContain("cannot read");
  expect(capture(["--help"]).stderr).toContain("What it changes");
});

test("a JSON key is never redacted, however random it looks, and a thinking signature is replaced whole", () => {
  const key = "cacheCreationEphemeral5mInputTokens";
  const other = "cacheCreationEphemeral1hInputTokens";
  const signature = made(
    "EpQCCkYICxgCKkB",
    "+RoMHTAD0s9/aB3cD4eF5gH6",
    "/iJ7kL8mN9==",
  );
  const text = lines(
    { modelUsage: { haiku: { [key]: 0, [other]: 18761 } } },
    { message: { content: [{ type: "thinking", thinking: "", signature }] } },
  );
  const out = parsed(capture([], text).stdout);
  expect(out[0]).toEqual({
    modelUsage: { haiku: { [key]: 0, [other]: 18761 } },
  });
  expect(out[1]).toEqual({
    message: {
      content: [{ type: "thinking", thinking: "", signature: REDACTED }],
    },
  });
});
