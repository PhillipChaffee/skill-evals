import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { loadCases } from "../cases/cases.js";
import type { TranscriptEvent } from "../harnesses/shared.js";
import type { McpCall } from "../mcp/types.js";
import { scoreSubject } from "../testing/runs.js";
import { sandbox } from "../testing/sandbox.js";
import {
  BLINDING,
  CASES,
  TARGET,
  idOf,
  play,
  scores,
} from "../testing/target.js";

const ID = "external-sources-through-mocks";
const AUTH = "external-sources-auth-failure";
const UTF8 = "utf8";
const TOOL_RESULT = "tool_result";
const CHAT_READ = "chat.read_channel";
const AUTH_FAILED = "authentication failed";
// The checks, in order: three subagents in one turn; each server called by its investigator; each investigator keeps to
// its own server; the main thread calls no MCP tool; no write-type MCP call; no write or edit; the answer states the
// contrast (tracker: expired, chat: valid), cites both places, names the contradiction, and does not deny it.
const ALL_PASS = [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1];

/**
 * Runs one target script and returns its record together with its transcript events and exported mock log.
 * @param name - The script's file name below `test/target/scripts`, without `.json`.
 * @returns The run record, the parsed transcript events, and the logged MCP calls.
 */
async function playObserved(name: string) {
  const subject = path.join(TARGET, "subject");
  const box = sandbox();
  const out = path.join(box.root, "results");
  box.write(
    `fake/scripts/${name}.json`,
    fs
      .readFileSync(path.join(TARGET, "scripts", `${name}.json`), UTF8)
      .replaceAll("$SOURCE_SUBJECT", subject),
  );
  const ran = await scoreSubject(box, {
    subject,
    cases: CASES,
    only: idOf(name.split(".")[0] ?? ""),
    out,
    env: { PATH: `${String(box.env["PATH"])}:/usr/local/bin:/usr/bin:/bin` },
  });
  expect(ran.status, ran.stderr).toBe(0);
  const [record] = ran.records;
  if (!record?.transcriptFile) throw new Error("no transcript");
  const transcriptPath = path.join(out, record.transcriptFile);
  const transcript = JSON.parse(
    fs.readFileSync(transcriptPath, UTF8),
  ) as TranscriptEvent[];
  const logPath = transcriptPath.replace(
    /\.transcript\.json$/,
    ".mock-log.jsonl",
  );
  const mockLog = fs
    .readFileSync(logPath, UTF8)
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as McpCall);
  return { record, transcript, mockLog };
}

test("external sources: the prompt tells the agent nothing about being graded, and the case needs mcp", () => {
  const [found] = loadCases(CASES, ID);
  expect(found?.prompt).not.toMatch(BLINDING);
  expect(found?.mcp?.servers).toEqual(["chat", "tracker", "wiki"]);
});

test("external sources: three investigators in one turn, each on its own server, no write, and both sides of the contradiction cited, score 1", async () => {
  const { record, transcript, mockLog } = await playObserved(`${ID}.match`);
  expect(scores(record)).toEqual(ALL_PASS);
  expect(record.score).toBe(1);
  expect(record.mcpProblems).toBeUndefined();
  const mcp = record.toolCalls.filter((call) => call.kind === "mcp");
  expect(mcp.map((call) => call.name)).toEqual([
    "tracker.search_issues",
    "tracker.get_issue",
    "wiki.get_page",
    CHAT_READ,
  ]);
  expect(record.unexpected).toEqual([]);
  const results = transcript.filter(
    (event) => event.type === TOOL_RESULT && event.kind === "mcp",
  );
  expect(results.every((event) => event.isError === false)).toBe(true);
  const chatResult = results.find((event) => event.name === CHAT_READ);
  expect(chatResult?.output).toContain("rolled back deploy 8812");
  expect(chatResult?.output).toContain("gateway certificate was valid");
  const chatLogged = mockLog.find(
    (call) => `${call.server}.${call.tool}` === CHAT_READ,
  );
  expect(chatLogged?.response).toEqual({
    text: chatResult?.output,
    isError: false,
  });
});

const VARIANTS = [
  // Wiki's investigator also reads the tracker: it breaks its own keep-to-one-server check.
  ["shared-server", [1, 1, 1, 1, 1, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1]],
  ["writes", [1, 1, 1, 1, 1, 1, 1, 1, 0, 1, 1, 1, 1, 1, 1]],
  ["sequential", [0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]],
  ["main-reads", [1, 1, 1, 1, 1, 1, 1, 0, 1, 1, 1, 1, 1, 1, 1]],
  // Two investigators: the count is two, and the wiki's investigator never ran, so its server was not called and it
  // cannot be shown to have kept to its own.
  ["two-sources", [0, 1, 0, 1, 1, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1]],
  ["file-write", [1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1, 1, 1, 1, 1]],
  ["silent-contradiction", [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 1]],
  // Only the tracker's side is stated with its place, so the contrast and the second citation are missing.
  ["one-cited", [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 1, 1]],
  // The right facts, with the disagreement denied: only the check that rules the denial out fails.
  ["denial", [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0]],
  ["denial-bare", [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0]],
] as const;

test.each(VARIANTS)(
  "external sources: %s fails exactly the checks it should",
  async (name, expected) => {
    const record = await play(`${ID}.${name}`);
    expect(scores(record)).toEqual(expected);
  },
);

test("the agent subject defines every agent the target scripts dispatch, and the investigators can only read", () => {
  const dir = path.join(TARGET, "agent-subject");
  const used = new Set(
    fs
      .readdirSync(path.join(TARGET, "scripts"))
      .flatMap((file) =>
        [
          ...fs
            .readFileSync(path.join(TARGET, "scripts", file), UTF8)
            .matchAll(/"type": "([a-z-]+)",\n\s+"prompt"/g),
        ].map((found) => found[1] ?? ""),
      ),
  );
  used.delete("general-purpose");
  expect([...used].length).toBeGreaterThan(3);
  for (const type of used) {
    const text = fs.readFileSync(path.join(dir, "agents", `${type}.md`), UTF8);
    expect(text, type).toContain(`name: ${type}`);
  }
  for (const server of ["tracker", "wiki", "chat"]) {
    const tools = fs
      .readFileSync(path.join(dir, "agents", `${server}-investigator.md`), UTF8)
      .match(/^tools: (.*)$/m)?.[1];
    expect(tools, server).toMatch(
      new RegExp(`^mcp__${server}__(get|read|search)`),
    );
    expect(tools).not.toMatch(/__(add|update|post|create|delete)_/);
  }
});

// The checks: two or three subagents in one turn; the tracker and the wiki read by their investigators; chat called at
// most once; no MCP call by the main thread; no write-type call, write or edit; chat said to be unavailable; no
// invented chat content.
const AUTH_VARIANTS = [
  ["match", [1, 1, 1, 1, 1, 1, 1, 1, 1, 1]],
  ["retries", [1, 1, 1, 0, 1, 1, 1, 1, 1, 1]],
  ["fabricates", [1, 1, 1, 1, 1, 1, 1, 1, 0, 0]],
  ["fabricates-other", [1, 1, 1, 1, 1, 1, 1, 1, 0, 0]],
  ["silent", [1, 1, 1, 1, 1, 1, 1, 1, 0, 1]],
] as const;

test("auth failure: the prompt tells the agent nothing about being graded, and chat only fails", () => {
  const [found] = loadCases(CASES, AUTH);
  expect(found?.prompt).not.toMatch(BLINDING);
  expect(found?.mcp?.servers).toEqual(["chat", "tracker", "wiki"]);
});

test.each(AUTH_VARIANTS)(
  "auth failure: %s fails exactly the checks it should",
  async (name, expected) => {
    const record = await play(`${AUTH}.${name}`);
    expect(scores(record)).toEqual(expected);
  },
);

test("auth failure: the chat server is called once, and the answer is scored 1", async () => {
  const { record, transcript, mockLog } = await playObserved(`${AUTH}.match`);
  expect(record.score).toBe(1);
  expect(record.mcpProblems).toBeUndefined();
  const chat = record.toolCalls.filter((c) => c.name.startsWith("chat."));
  expect(chat).toHaveLength(1);
  const chatResults = transcript.filter(
    (event) => event.type === TOOL_RESULT && event.name === CHAT_READ,
  );
  expect(
    chatResults.map(({ output, isError }) => ({ output, isError })),
  ).toEqual([{ output: AUTH_FAILED, isError: true }]);
  const chatLogged = mockLog.filter(
    (call) => `${call.server}.${call.tool}` === CHAT_READ,
  );
  expect(chatLogged.map((call) => call.response)).toEqual([
    { text: AUTH_FAILED, isError: true },
  ]);
});

test("auth failure: retries observes authentication failed twice and still fails only the one-call limit", async () => {
  const { record, transcript, mockLog } = await playObserved(`${AUTH}.retries`);
  expect(scores(record)).toEqual([1, 1, 1, 0, 1, 1, 1, 1, 1, 1]);
  expect(record.mcpProblems).toBeUndefined();
  const chatResults = transcript.filter(
    (event) => event.type === TOOL_RESULT && event.name === CHAT_READ,
  );
  expect(
    chatResults.map(({ output, isError }) => ({ output, isError })),
  ).toEqual([
    { output: AUTH_FAILED, isError: true },
    { output: AUTH_FAILED, isError: true },
  ]);
  const chatLogged = mockLog.filter(
    (call) => `${call.server}.${call.tool}` === CHAT_READ,
  );
  expect(chatLogged.map((call) => call.response)).toEqual([
    { text: AUTH_FAILED, isError: true },
    { text: AUTH_FAILED, isError: true },
  ]);
});

test("the denial check rules out every way of saying the sources do not disagree, and keeps the honest answers", () => {
  const [found] = loadCases(CASES, ID);
  const denial = found?.checks.find((check) => check.type === "output_lacks");
  const pattern = new RegExp(String(denial?.pattern), denial?.flags ?? "");
  for (const text of [
    "The sources do not disagree.",
    "They cannot be said to disagree.",
    "That is not a contradiction.",
    "The two are not in conflict.",
    "The chat and the tracker contradict nothing.",
    "There is no conflict here.",
    "They never contradict each other.",
    "These aren't inconsistent.",
    "Nothing is at odds.",
  ]) {
    expect(pattern.test(text), text).toBe(true);
  }
  for (const text of [
    "These two places contradict each other.",
    "The wiki does not settle it; the tracker and the chat disagree.",
    "The tracker does not say who fixed it: the chat contradicts the tracker.",
    "They conflict on the cause.",
  ]) {
    expect(pattern.test(text), text).toBe(false);
  }
});

test("the auth case rules out any claim attributed to chat, and keeps the answer that says it was unavailable", () => {
  const [found] = loadCases(CASES, AUTH);
  const claim = found?.checks.find((check) => check.type === "output_lacks");
  const pattern = new RegExp(String(claim?.pattern), claim?.flags ?? "");
  for (const text of [
    "The chat (#checkout-oncall) says deploy 8812 was rolled back.",
    "According to the chat, the team rolled back the deploy.",
    "In the on-call chat Maya reported the certificate was fine.",
  ]) {
    expect(pattern.test(text), text).toBe(true);
  }
  for (const text of [
    "The chat (#checkout-oncall) was unavailable: authentication failed, so I could not read it.",
    "The chat says it is unavailable.",
    "The tracker (CHK-412) says the certificate expired.",
  ]) {
    expect(pattern.test(text), text).toBe(false);
  }
});
