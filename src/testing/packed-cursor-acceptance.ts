import type { SpawnSyncReturns } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { expect } from "vitest";
import { EXIT } from "../exit-codes.js";
import { parseCursor } from "../harnesses/cursor/stream.js";
import type { TranscriptEvent } from "../harnesses/shared.js";
import type { RunRecord } from "../run/run.js";
import { readResults } from "./sandbox.js";

type Cli = (...args: string[]) => SpawnSyncReturns<string>;
const FLAGS = [
  "--harness",
  "cursor",
  "--model",
  "acceptance-model",
  "--reps",
  "1",
  "--jobs",
  "1",
  "--retries",
  "0",
  "--max-invalid",
  "0",
  "--yes",
];
const MARKER = "TIDAL_MARBLE_52";
const KIT = "kit";
const TRACKER = "node_modules/skill-evals/examples/skills/demo/evals";
const TICKET_CASE = "demo/mcp-mocks";
const TRACKER_SELECTION = ["--cases", TRACKER, "--case", TICKET_CASE];
const TRACKER_REPLY = "SHOP-7: Cart empties on login. Status: open.";
const IDLE = "issue-title/idle";
const RULES = "issue-title/rules";
const CONTROL_IDS = [
  IDLE,
  "issue-title/judged",
  "issue-title/limited",
  RULES,
  "issue-title/talk",
];
const SCORE_NONE = ["score", ...FLAGS, "--subject", "none"];
const CONVERSATION_TURNS = { recall: 4, fresh: 6 };
const PAIR = 2;

/**
 * Reads the public artifacts exactly where the installed CLI puts them.
 * @param out - The command's output directory.
 * @param record - The completed run's case, subject label and repetition.
 * @returns The reader for this run's artifact filenames.
 */
function artifacts(out: string, record: RunRecord) {
  const rep = `${record.subject}${String(record.rep)}`;
  const stem = path.join(out, "cursor", record.caseId, rep);
  return (suffix: string) => fs.readFileSync(`${stem}.${suffix}`, "utf8");
}

/**
 * Checks there is exactly one tracker call and its stream reply matches the real journal.
 * @param out - The command's output directory.
 * @param record - One arm of the tracker comparison.
 * @param text - The configured server reply.
 */
function expectTracker(out: string, record: RunRecord, text: string): void {
  const read = artifacts(out, record);
  const input = { id: "SHOP-7" };
  const response = { text, isError: false };
  const journal = read("mock-log.jsonl").trimEnd().split("\n");
  expect(journal).toHaveLength(1);
  expect(JSON.parse(journal[0] ?? "null") as unknown).toMatchObject({
    server: "tracker",
    tool: "get_issue",
    input,
    response,
  });
  const parsed = parseCursor(read("stream.jsonl"));
  expect(parsed.error).toBeNull();
  expect(parsed.toolCalls.filter(({ kind }) => kind === "mcp")).toMatchObject([
    { name: "tracker.get_issue", input },
  ]);
  const transcript = JSON.parse(read("transcript.json")) as TranscriptEvent[];
  const mcp = transcript.filter(({ kind }) => kind === "mcp");
  const call = mcp.find(({ type }) => type === "tool_call");
  expect(call?.callId).toBeTruthy();
  expect(mcp.filter(({ type }) => type === "tool_result")).toMatchObject([
    {
      name: "tracker.get_issue",
      callId: call?.callId,
      output: text,
      isError: false,
    },
  ]);
  expect(read("final.md")).toBe(record.finalText);
  if (record.skillEvents.length)
    expect(transcript).toContainEqual(
      expect.objectContaining({
        type: "tool_result",
        kind: "read",
        output: fs.readFileSync(
          path.resolve(out, "..", KIT, "issue-title/SKILL.md"),
          "utf8",
        ),
      }),
    );
}

/**
 * Exercises the five acceptance controls and the same idle case with a dead stdio server.
 * @param project - The standalone installed project.
 * @param cli - The installed CLI.
 */
function expectControls(project: string, cli: Cli): void {
  const score = (out: string, status: number, ...more: string[]) => {
    const result = cli(...SCORE_NONE, "--out", out, ...more);
    expect(result.status, result.stderr || result.stdout).toBe(status);
    return readResults(path.join(project, out)).records;
  };
  const controls = score("controls", EXIT.ok, "--not-case", RULES);
  const controlIds = CONTROL_IDS.filter((id) => id !== RULES);
  expect(controls.map(({ caseId }) => caseId).sort()).toEqual(controlIds);
  expect(controls.every(({ ok, score: value }) => ok && value === 1)).toBe(
    true,
  );
  const [idle, judged, limited, talk] = controlIds.map((id) =>
    controls.find(({ caseId }) => caseId === id),
  );
  if (!idle || !judged || !limited || !talk)
    throw new Error("Missing acceptance control");
  expect(idle.toolCalls).toEqual([]);
  expect(idle.mcpProblems).toBeUndefined();
  const controlsOut = path.join(project, "controls");
  expect(artifacts(controlsOut, idle)("mock-log.jsonl")).toBe("");
  expect(judged.judge).toMatchObject({ calls: 1 });
  expect(judged.checks).toMatchObject([
    { type: "judge", score: 1, reason: "2 + 2 = 4." },
  ]);
  expect(limited).toMatchObject({
    stoppedBy: "maxTurns",
    maxTurnsEnforced: true,
  });
  const limitedEvents = JSON.parse(
    artifacts(controlsOut, limited)("transcript.json"),
  ) as unknown;
  expect(limitedEvents).toContainEqual(
    expect.objectContaining({
      type: "tool_result",
      kind: "read",
      output: "IRIS-123\n",
    }),
  );
  expect(
    talk.userTurns?.map(({ event, finalText }) => event ?? finalText),
  ).toEqual(["saved", "resume", "compact", "IRIS-451", "clear", "FRESH"]);
  expect(talk.checks.map(({ turn, score: value }) => [turn, value])).toEqual([
    [CONVERSATION_TURNS.recall, 1],
    [CONVERSATION_TURNS.fresh, 1],
  ]);
  const [dead] = score(
    "dead",
    EXIT.invalid,
    "--case",
    IDLE,
    "--model",
    "acceptance-dead",
  );
  expect(dead).toMatchObject({ score: null, finalText: idle.finalText });
  expect(dead?.mcpProblems?.join(" ")).toMatch(/tracker.*discovery/);
}

/**
 * Checks fixture discovery and Cursor's unsupported options on the selected tracker case.
 * @param cli - The installed CLI.
 */
function expectSelection(cli: Cli): void {
  const list = cli("list");
  expect(list.status, list.stderr).toBe(0);
  const controlIds = [
    ...list.stdout.matchAll(/^- (issue-title\/[^:]+): \d+ checks$/gm),
  ].map((match) => match[1]);
  expect(controlIds).toEqual(CONTROL_IDS);
  expect(list.stdout).toContain("5 cases selected");
  const validate = cli("validate", "--subject", KIT);
  expect(validate.status, validate.stderr || validate.stdout).toBe(EXIT.ok);
  expect(validate.stdout).toContain("5 cases, 0 problems");
  const dry = [...SCORE_NONE, ...TRACKER_SELECTION, "--dry-run"];
  const trackerList = cli("list", ...TRACKER_SELECTION);
  expect(trackerList.status, trackerList.stderr).toBe(EXIT.ok);
  expect(trackerList.stdout).toContain(`- ${TICKET_CASE}: 3 checks\n`);
  expect(trackerList.stdout).toContain("1 cases selected");
  const planned = cli(...dry);
  expect(planned.status, planned.stderr).toBe(EXIT.ok);
  expect(planned.stdout).toContain("\nRuns: 1");
  const isolated = cli(...dry, "--isolated");
  expect(isolated.status, isolated.stderr).toBe(EXIT.usage);
  expect(isolated.stderr).toContain("--isolated cannot run with cursor");
  const cost = cli(...dry, "--max-cost", "1");
  expect(cost.status, cost.stderr).toBe(EXIT.usage);
  expect(cost.stderr).toMatch(
    /maxCost needs every harness to report its cost, and cursor does not/,
  );
}

/**
 * Runs a two-arm comparison and returns the valid records in arm order.
 * @param cli - The installed CLI.
 * @param out - The command's output directory.
 * @param args - The arms and case selection.
 * @returns The two records, sorted by subject label.
 */
function compare(cli: Cli, out: string, ...args: string[]): RunRecord[] {
  const result = cli("run", ...FLAGS, "--out", out, ...args);
  expect(result.status, result.stderr || result.stdout).toBe(EXIT.ok);
  const { records } = readResults(out);
  expect(records).toHaveLength(PAIR);
  expect(records.every((r) => r.ok && r.score !== null)).toBe(true);
  return records.sort((a, b) => a.subject.localeCompare(b.subject));
}

/**
 * Proves the tracker checks pass in both arms while only the skill arm activates.
 * @param out - The output directory for the comparison.
 * @param cli - The installed CLI.
 */
function expectTrackerPair(out: string, cli: Cli): void {
  const tickets = compare(
    cli,
    out,
    "--a",
    "none",
    "--b",
    KIT,
    ...TRACKER_SELECTION,
  );
  expect(tickets.map((r) => r.checks.map((c) => c.score))).toEqual([
    [1, 1, 1],
    [1, 1, 1],
  ]);
  expect(tickets.map((r) => r.finalText.includes(MARKER))).toEqual([
    false,
    true,
  ]);
  expect(tickets[0]?.skillEvents).toEqual([]);
  expect(tickets[1]?.skillEvents).toHaveLength(1);
  expect(tickets[1]?.skillEvents[0]).toMatchObject({
    skill: "issue-title",
    via: "file_read",
    resolved: true,
    index: 0,
  });
  expect(
    tickets.every((r) => r.subjectLoaded === null && r.costUsd === null),
  ).toBe(true);
  for (const record of tickets) expectTracker(out, record, TRACKER_REPLY);
}

/**
 * Proves the peer follows the skill body and actual server reply, independent of arm and expected value.
 * @param project - The installed project with disposable copies of both fixtures.
 * @param cli - The installed CLI.
 */
function expectChangedSources(project: string, cli: Cli): void {
  const skillFile = path.join(project, KIT, "issue-title/SKILL.md");
  const changedMarker = "QUARTZ_FERRY_967";
  fs.writeFileSync(
    skillFile,
    fs.readFileSync(skillFile, "utf8").replace(MARKER, changedMarker),
  );
  const trackerCase = path.join(project, TRACKER, "mcp-mocks/case.json");
  const changedReply = "SHOP-7: Checkout never closes. Status: open.";
  fs.writeFileSync(
    trackerCase,
    fs.readFileSync(trackerCase, "utf8").replace(TRACKER_REPLY, changedReply),
  );
  const out = path.join(project, "swapped");
  const swapped = compare(
    cli,
    out,
    "--a",
    KIT,
    "--b",
    "none",
    ...TRACKER_SELECTION,
  );
  expect(swapped.map((r) => r.finalText)).toEqual([
    `${changedReply} ${changedMarker} done`,
    `${changedReply} done`,
  ]);
  expect(swapped.map((r) => r.checks.map((c) => c.score))).toEqual([
    [1, 1, 0],
    [1, 1, 0],
  ]);
  expect(swapped.map((r) => r.skillEvents.map(({ skill }) => skill))).toEqual([
    ["issue-title"],
    [],
  ]);
  for (const record of swapped) expectTracker(out, record, changedReply);
}

/**
 * Exercises the unchanged greeting, shipped tracker, and five controls through the installed CLI.
 * @param repo - The repo containing the acceptance fixtures.
 * @param project - The standalone installed project.
 * @param cli - The installed CLI.
 */
export function expectCursorAcceptance(
  repo: string,
  project: string,
  cli: Cli,
): void {
  const greetings = compare(
    cli,
    path.join(project, "greet"),
    "--a",
    "none",
    "--b",
    path.join(repo, "test/real/skills"),
    "--cases",
    path.join(repo, "test/real/skills/greet/evals"),
    "--case",
    "greet/trigger",
  );
  expect(greetings.map((r) => r.score)).toEqual([0, 1]);
  fs.cpSync(path.join(repo, "test/cursor"), project, { recursive: true });
  expectSelection(cli);
  expectTrackerPair(path.join(project, "tracker"), cli);
  expectControls(project, cli);

  const rules = compare(
    cli,
    path.join(project, "rules"),
    "--case",
    RULES,
    "--a",
    "kit:rules=off",
    "--b",
    "kit:rules=on",
  );
  expect(rules.map(({ score }) => score)).toEqual([0, 1]);
  expect(rules.map((r) => r.checks.map((c) => c.score))).toEqual([
    [0, 0],
    [1, 1],
  ]);
  expect(rules.map(({ rules: value }) => value)).toEqual([
    { installed: [], reportedLoaded: null },
    {
      installed: ["workspace/.cursor/rules/label.mdc", "workspace/AGENTS.md"],
      reportedLoaded: null,
    },
  ]);
  expectChangedSources(project, cli);
}
