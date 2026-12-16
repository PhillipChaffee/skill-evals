import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { beforeAll, expect, test } from "vitest";
import { EXIT } from "../exit-codes.js";
import type { TranscriptEvent } from "../harnesses/shared.js";
import type { RunRecord } from "../run.js";
import {
  buildCursorWorker,
  CASE,
  cursorRig,
  KEY,
  MODEL,
  plantCursorTurns as plant,
} from "../testing/cursor-turns.js";
import { supportsCursor } from "../testing/packed-cursor.js";
import { readResults } from "../testing/sandbox.js";
import { resultsByCall } from "../transcript.js";

const SAVE = "session:save";
const FOLLOW = "session:follow";
const COMPACT = { event: "compact" };
const ONE = { prompt: "one.md" };
const TWO = { prompt: "two.md" };
const TIMEOUT = 30_000;

let buildDir: string;

beforeAll(() => {
  const build = buildCursorWorker();
  buildDir = build.dir;
  return build.dispose;
}, TIMEOUT);

const rig = () => cursorRig(buildDir);

const LEGACY_LOGINS = [".cursor/auth.json", ".config/cursor/auth.json"];
const DUMMY_LOGIN = "dummy-operator-login-for-archive-exclusion";

/**
 * Plants fake operator logins and a prompt that checks for copies before creating its own.
 * @param kit - The isolated runner.
 * @param checks - The checks to score after the prompt.
 */
function plantLegacyLogins(
  kit: ReturnType<typeof rig>,
  checks: object[],
): void {
  for (const login of LEGACY_LOGINS) kit.box.write(login, DUMMY_LOGIN);
  kit.box.write(`${CASE}/prompt.md`, "legacy auth paths");
  kit.box.write(`${CASE}/case.json`, { checks });
}

test.skipIf(!supportsCursor)(
  "Cursor copies no login files and removes legacy login paths before a command check",
  async () => {
    const kit = rig();
    plantLegacyLogins(kit, [
      { type: "output_contains", text: "[false,false]" },
      ...LEGACY_LOGINS.map((login) => ({
        type: "file_exists",
        path: login,
        root: "home",
      })),
      {
        type: "command",
        run: LEGACY_LOGINS.map((login) => `test ! -e "$HOME/${login}"`).join(
          " && ",
        ),
      },
    ]);
    const ran = await kit.score();
    expect(ran.status, ran.stderr).toBe(EXIT.ok);
    const [record] = readResults(kit.out).records;
    expect(record?.checks.map(({ score }) => score)).toEqual([1, 1, 1, 1]);
  },
  TIMEOUT,
);

test.skipIf(!supportsCursor)(
  "a kept Cursor archive excludes the legacy login paths and matching content",
  async () => {
    const kit = rig();
    plantLegacyLogins(kit, [
      { type: "output_contains", text: "[false,false]" },
    ]);
    for (const login of LEGACY_LOGINS)
      kit.box.write(`${CASE}/workspace/${login}`, "{}");
    kit.box.write(`${CASE}/workspace/notes.txt`, "kept");
    kit.box.write(`${CASE}/workspace/renamed.json`, DUMMY_LOGIN);
    const ran = await kit.score("--keep-workspaces");
    expect(ran.status, ran.stderr).toBe(EXIT.ok);
    const [record] = readResults(kit.out).records;
    const archive = record?.workspaceArchive;
    expect(archive?.omitted).toEqual([
      "workspace/renamed.json",
      "seed/renamed.json",
    ]);
    const names = execFileSync(
      "tar",
      ["-tf", path.join(kit.out, archive?.path ?? "")],
      { encoding: "utf8" },
    )
      .trim()
      .split("\n");
    expect(names).toContain("workspace/notes.txt");
    expect(names).toContain("seed/notes.txt");
    for (const root of ["workspace", "seed", "home"]) {
      for (const login of LEGACY_LOGINS)
        expect(names).not.toContain(`${root}/${login}`);
      expect(names).not.toContain(`${root}/renamed.json`);
    }
  },
  TIMEOUT,
);

/**
 * Inspects the kept outputs for turn slices and data that must stay private.
 * @param out - The results directory.
 * @param record - The scored case, with kept artifacts.
 */
function expectOutputs(out: string, record: RunRecord | undefined): void {
  if (!record?.transcriptFile || !record.workspaceArchive)
    throw new Error("expected transcript and archive");
  const transcript = JSON.parse(
    fs.readFileSync(path.join(out, record.transcriptFile), "utf8"),
  ) as TranscriptEvent[];
  expect(resultsByCall(transcript).size).toBe(2);
  expect(transcript.filter(({ type }) => type === "tool_call")).toMatchObject([
    { callId: "0:shared-read", userTurn: 1, turn: 1 },
    { callId: "1:shared-read", userTurn: 2, turn: 2 },
  ]);
  expect(transcript.filter(({ type }) => type === "lifecycle")).toMatchObject([
    { name: "resume", userTurn: 3 },
    { name: "compact", userTurn: 4 },
    { name: "clear", userTurn: 6 },
  ]);
  const archive = path.join(out, record.workspaceArchive.path);
  expect(
    execFileSync("tar", ["-tf", archive], { encoding: "utf8" }),
  ).not.toMatch(/sessions|agents\.jsonl/);
  expect(fs.readFileSync(archive).includes(KEY)).toBe(false);
  const stream = record.transcriptFile.replace(
    ".transcript.json",
    ".stream.jsonl",
  );
  expect(fs.readFileSync(path.join(out, stream), "utf8")).not.toContain(
    "PRIVATE SUMMARY",
  );
}

const RECALL = "session:recall";
const FRESH = "session:fresh";
const HISTORY = "an earlier user message";

/**
 * Places both the initial history block and a mock used only for startup discovery.
 * @param kit - The test runner with its own inputs and results.
 */
function plantConversation(kit: ReturnType<typeof rig>): void {
  plant(
    kit,
    [
      ONE,
      TWO,
      { event: "resume" },
      COMPACT,
      { prompt: "recall.md" },
      { event: "clear" },
      { prompt: "fresh.md" },
    ],
    {
      prompts: {
        "one.md": SAVE,
        "two.md": FOLLOW,
        "recall.md": RECALL,
        "fresh.md": FRESH,
      },
      tracker: ["unused"],
    },
  );
  kit.box.write(`${CASE}/history.json`, [{ role: "user", text: HISTORY }]);
}

test.skipIf(!supportsCursor)(
  "continuation survives process exit but clear forgets",
  async () => {
    const kit = rig();
    plantConversation(kit);
    const ran = await kit.score("--keep-workspaces");
    expect(ran.status, ran.stderr).toBe(0);
    const [record] = readResults(kit.out).records;
    expect(record).toMatchObject({
      score: 1,
      tokens: null,
      historyMode: "preamble",
    });
    expect(record?.mcpProblems).toBeUndefined();
    const trace = kit.actions();
    const actions = trace.map(({ action }) => action);
    const ids = trace.map(({ id }) => id);
    expect(actions).toEqual([
      "create",
      "resume",
      "summarize",
      "resume",
      "create",
    ]);
    expect(new Set(trace.map(({ pid }) => pid)).size).toBe(5);
    expect(new Set(trace.map(({ model }) => model))).toEqual(new Set([MODEL]));
    expect(new Set(ids.slice(0, 4)).size).toBe(1);
    expect(ids[4]).not.toBe(ids[0]);
    expect(trace[0]?.prompt).toContain(HISTORY);
    expect(trace.slice(1).map(({ prompt }) => prompt)).toEqual([
      FOLLOW,
      undefined,
      RECALL,
      FRESH,
    ]);
    const replies = record?.userTurns?.flatMap(({ kind, finalText }) =>
      kind === "prompt" ? [finalText] : [],
    );
    expect(replies).toEqual(["saved", "IRIS-451", "IRIS-451", "FRESH"]);
    expect(record?.userTurns?.map(({ sessionId }) => sessionId)).toEqual([
      ids[0],
      ids[1],
      null,
      ids[2],
      ids[3],
      null,
      ids[4],
    ]);
    expectOutputs(kit.out, record);
  },
  TIMEOUT,
);

test.skipIf(!supportsCursor)(
  "separate attempts cannot share progress",
  async () => {
    const kit = rig();
    plant(kit, [ONE, { event: "clear" }, TWO], {
      prompts: { "one.md": "tracker first", "two.md": "tracker next" },
      tracker: ["running", "success"],
    });
    const ran = await kit.score("--reps", "2", "--jobs", "2");
    expect(ran.status, ran.stderr).toBe(0);
    const records = readResults(kit.out).records;
    expect(new Set(records.map(({ caseId }) => caseId)).size).toBe(1);
    const firstTurns = records.flatMap(({ userTurns }) => userTurns?.[0] ?? []);
    const firstReplies = firstTurns.map(({ finalText }) => finalText);
    const firstIds = firstTurns.map(({ sessionId }) => sessionId);
    expect(firstReplies).toEqual(["running", "running"]);
    expect(new Set(firstIds).size).toBe(2);
    expect(records.map(({ finalText }) => finalText)).toEqual([
      "success",
      "success",
    ]);
    expect(records.map(({ score }) => score)).toEqual([1, 1]);
  },
  TIMEOUT,
);

test.skipIf(!supportsCursor)(
  "a retry starts with a new session and mock queue",
  async () => {
    const kit = rig();
    plant(kit, [ONE, TWO], {
      prompts: { "one.md": "tracker retry", "two.md": "tracker next" },
      tracker: ["running", "success"],
    });
    const { value } = await kit.run({ retries: 1, rateLimitBackoffMs: 0 });
    const [record] = value.records;
    expect(record).toMatchObject({
      score: 1,
      finalText: "success",
    });
    expect(record?.attempts).toHaveLength(1);
    expect(record?.attempts?.[0]?.error).toMatch(/429/);
    const trace = kit.actions();
    expect(trace.map(({ action, answer }) => [action, answer])).toEqual([
      ["create", "running"],
      ["create", "running"],
      ["resume", "success"],
    ]);
    expect(trace[0]?.id).not.toBe(trace[1]?.id);
    expect(trace[1]?.id).toBe(trace[2]?.id);
  },
  TIMEOUT,
);

test.skipIf(!supportsCursor)(
  "turn zero's discovery receipt cannot vouch for a later prompt",
  async () => {
    const kit = rig();
    plant(kit, [ONE, { event: "resume" }, TWO], {
      prompts: { "one.md": "mcp:idle", "two.md": "mcp:idle:broken-stale" },
      tracker: ["unused"],
    });
    const ran = await kit.score();
    expect(ran.status, ran.stderr).toBe(EXIT.invalid);
    const [record] = readResults(kit.out).records;
    expect(record).toMatchObject({
      finalText: "pong",
      score: null,
    });
    expect(record?.mcpProblems).toHaveLength(1);
    expect(record?.mcpProblems?.[0]).toMatch(/tracker.*missing.*turn 2/);
  },
  TIMEOUT,
);

test.skipIf(!supportsCursor).each([
  ["missing-row", TWO, /checkpoint/],
  ["missing-checkpoint", TWO, /checkpoint/],
  ["different-id", TWO, /session id/i],
  ["absent-summary", COMPACT, /compaction/i],
  ["failed-summary", COMPACT, /compaction/i],
  ["fallback-summary", COMPACT, /compaction/i],
  ["failed-wait", COMPACT, /compaction/i],
] as const)(
  "no silent replacement conversation: %s",
  async (mode, turn, error) => {
    const kit = rig();
    const compaction = turn === COMPACT;
    plant(kit, [ONE, turn, { prompt: "after.md" }], {
      prompts: {
        "one.md": `${SAVE}:${mode}`,
        "two.md": FOLLOW,
        "after.md": RECALL,
      },
      ...(compaction && { tracker: ["unused"] }),
    });
    const ran = await kit.score();
    expect(ran.status, ran.stderr).toBe(EXIT.invalid);
    const [record] = readResults(kit.out).records;
    expect(record?.score).toBeNull();
    expect(record?.error).toMatch(error);
    expect(record?.userTurns?.at(-1)?.skipped).toBe("stopped");
    expect(record?.mcpProblems).toBeUndefined();
    expect(kit.actions().map(({ action }) => action)).toEqual(
      compaction ? ["create", "summarize"] : ["create"],
    );
  },
  TIMEOUT,
);

test.skipIf(!supportsCursor)(
  "trailing compaction retains the previous answer without reporting its private summary",
  async () => {
    const kit = rig();
    plant(kit, [ONE, COMPACT], { prompts: { "one.md": SAVE } });
    const ran = await kit.score();
    expect(ran.status, ran.stderr).toBe(0);
    const [record] = readResults(kit.out).records;
    expect(record).toMatchObject({
      score: 1,
      finalText: "saved",
      tokens: null,
    });
    expect(record?.userTurns?.at(-1)).toMatchObject({
      event: "compact",
      finalText: "",
    });
  },
  TIMEOUT,
);

test.skipIf(!supportsCursor)(
  "compaction reports only its own usage and lifecycle",
  async () => {
    const kit = rig();
    kit.box.write("one.txt", "IRIS-451");
    const { sessionId } = await kit.worker({
      prompt: `${SAVE}:reported-usage`,
    });
    const summary = await kit.worker({ compact: true, sessionId });
    expect(summary).toMatchObject({
      error: null,
      sessionId,
      finalText: "",
      tokens: { input: 7, output: 2 },
      transcript: [{ type: "lifecycle", name: "compact", role: "system" }],
    });
    const missing = await kit.worker({
      compact: true,
      sessionId: "unknown-local-id",
    });
    expect(missing.error).toMatch(/checkpoint/);
    expect(missing.transcript).toEqual([]);
  },
);
