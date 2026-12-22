import fs from "node:fs";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { EXIT } from "../exit-codes.js";
import * as runtime from "../harnesses/cursor/runtime.js";
import { CONFIG_FILE } from "../project.js";
import { choice, decisionServer, yesNo } from "../testing/decision-server.js";
import { PASS } from "../testing/judged.js";
import { plantCase, plugin } from "../testing/plant.js";
import {
  FIXED,
  KEEP,
  REJUDGED,
  judged,
  onlyRecord,
  promptsOf,
  resultsIn,
  scoredWith,
} from "../testing/rejudge.js";
import { sandbox } from "../testing/sandbox.js";
import { startsOf } from "../testing/suite.js";

const CLAUDE = "claude-code";
const RUBRIC = "It names the fix.";
const DIFFERS = "the judge differs";
const JUDGE_HARNESS = "--judge-harness";
const JUDGE_MODEL = "--judge-model";
const STORED = "results/results.json";
const INSIDE = "is inside the directory being re-judged";

test("the recorded decision model serves both the cache key and the request, whatever the config says", async () => {
  const box = sandbox();
  const server = await decisionServer([
    { answers: { q1: yesNo(0.9), q2: choice({ a: 1 }) } },
  ]);
  const owned = plugin(box, "plugin-owned", { answer: "It is fixed now." });
  box.write(CONFIG_FILE, {
    env: ["BASETEN_API_KEY"],
    decisionModel: "other-model",
    decisionUrl: server.url,
  });
  const question = (text: string) => ({
    type: "decision",
    question: text,
    expect: "yes",
  });
  const cases = plantCase(box, [question("Is it plain?")]);
  const out = path.join(box.root, "results");
  const env = { BASETEN_API_KEY: "skill-evals-decision-key" };
  await box.cli(
    [
      ...["score", "--subject", owned, "--cases", cases, "--reps", "1"],
      ...["--out", out, "--decision-model", "decider"],
    ],
    env,
  );
  const hit = await box.cli(["rejudge", out, "--cases", cases], env);
  expect(hit.status, hit.stderr).toBe(EXIT.ok);
  expect(server.received).toHaveLength(1);
  box.write("cases/evals/restate/case.json", {
    checks: [question("Is it clear?")],
  });
  const miss = await box.cli(
    ["rejudge", out, "--cases", cases, "--out", `${out}-b`],
    env,
  );
  expect(miss.status, miss.stderr).toBe(EXIT.ok);
  expect(server.received).toHaveLength(2);
  expect(server.received[1]?.body.model).toBe("decider");
});

test("a source scored with --lenient is rejudged with it, cases included", async () => {
  const scored = await scoredWith([FIXED], {
    flags: ["--lenient"],
    extra: { "unknown-key": 1 },
  });
  const ran = await scored.rejudge();
  expect(ran.status, ran.stderr).toBe(EXIT.ok);
  const strict = await scored.rejudge(["--out", `${scored.out}-s`]);
  expect(strict.status, strict.stderr).toBe(EXIT.ok);
});

test("a source judged by a named harness is rejudged by it, recorded or parsed", async () => {
  const scored = await scoredWith([judged(RUBRIC)], {
    replies: [PASS],
    flags: [JUDGE_HARNESS, CLAUDE, JUDGE_MODEL, "judge-one"],
  });
  expect(resultsIn(scored.out).meta.judge).toMatchObject({
    via: "harness",
    harness: CLAUDE,
  });
  const before = startsOf(scored.box);
  const ran = await scored.rejudge();
  expect(ran.stderr).not.toContain(DIFFERS);
  expect(startsOf(scored.box)).toBe(before);
  const stored = resultsIn(scored.out);
  scored.box.write(STORED, {
    ...stored,
    meta: { ...stored.meta, judge: undefined },
  });
  const old = await scored.rejudge();
  expect(old.stderr).not.toContain(DIFFERS);
  expect(startsOf(scored.box)).toBe(before);
  expect(onlyRecord(scored.out, REJUDGED).judge).toMatchObject({
    cacheHits: 1,
  });
});

test("naming the harness under test as the judge is no change, and keeps the recorded model", async () => {
  const scored = await scoredWith([judged(RUBRIC)], {
    replies: [PASS],
    flags: [JUDGE_MODEL, "judge-one"],
  });
  const before = startsOf(scored.box);
  const ran = await scored.rejudge([JUDGE_HARNESS, CLAUDE]);
  expect(ran.stderr).not.toContain(DIFFERS);
  expect(startsOf(scored.box)).toBe(before);
  expect(promptsOf(scored.box.root)).toBe(1);
});

test("--out is checked after the source lock, and nothing is created when the source is busy", async () => {
  const scored = await scoredWith([FIXED]);
  const other = path.join(scored.box.root, "fresh");
  fs.writeFileSync(
    path.join(scored.out, ".lock"),
    JSON.stringify({ pid: process.pid, hostname: "elsewhere" }),
  );
  const ran = await scored.rejudge(["--out", other]);
  expect(ran.status).toBe(EXIT.usage);
  expect(fs.existsSync(other)).toBe(false);
});

test("the source lock is released when --out cannot be locked", async () => {
  const scored = await scoredWith([FIXED]);
  const busy = path.join(scored.box.root, "busy");
  fs.mkdirSync(busy);
  fs.writeFileSync(
    path.join(busy, ".lock"),
    JSON.stringify({ pid: process.pid, hostname: "elsewhere" }),
  );
  const ran = await scored.rejudge(["--out", busy]);
  expect(ran.status).toBe(EXIT.usage);
  expect(fs.existsSync(path.join(scored.out, ".lock"))).toBe(false);
});

test("--out inside the directory being re-judged is a usage error", async () => {
  const scored = await scoredWith([FIXED]);
  const ran = await scored.rejudge(["--out", path.join(scored.out, "sub")]);
  expect(ran.status).toBe(EXIT.usage);
  expect(ran.stderr).toContain(INSIDE);
});

test("--out in a folder of the source whose name starts with two dots is a usage error", async () => {
  const scored = await scoredWith([FIXED]);
  const out = path.join(scored.out, "..sub");
  const ran = await scored.rejudge(["--out", out]);
  expect(ran.status).toBe(EXIT.usage);
  expect(ran.stderr).toContain(INSIDE);
  expect(fs.existsSync(out)).toBe(false);
});

test("--out that is a link into the directory being re-judged is a usage error", async () => {
  const scored = await scoredWith([FIXED]);
  const inner = path.join(scored.out, "inner");
  fs.mkdirSync(inner);
  const link = path.join(scored.box.root, "link-out");
  fs.symlinkSync(inner, link);
  const ran = await scored.rejudge(["--out", link]);
  expect(ran.status).toBe(EXIT.usage);
  expect(ran.stderr).toContain(INSIDE);
  expect(fs.readdirSync(inner)).toEqual([]);
});

test("--out not yet made under a link into the directory being re-judged is a usage error", async () => {
  const scored = await scoredWith([FIXED]);
  const inner = path.join(scored.out, "inner");
  fs.mkdirSync(inner);
  const link = path.join(scored.box.root, "link-out");
  fs.symlinkSync(inner, link);
  const ran = await scored.rejudge(["--out", path.join(link, "new")]);
  expect(ran.status).toBe(EXIT.usage);
  expect(ran.stderr).toContain(INSIDE);
  expect(fs.readdirSync(inner)).toEqual([]);
});

test("--out through a link whose target climbs out of another link into the source is a usage error", async () => {
  const scored = await scoredWith([FIXED]);
  const inside = path.join(scored.out, "deep", "w");
  fs.mkdirSync(path.join(scored.out, "deep", "b"), { recursive: true });
  fs.mkdirSync(inside);
  fs.mkdirSync(path.join(scored.box.root, "w"));
  fs.symlinkSync(
    path.join(scored.out, "deep", "b"),
    path.join(scored.box.root, "other"),
  );
  const link = path.join(scored.box.root, "lnk");
  fs.symlinkSync(["other", "..", "w"].join(path.sep), link);
  const ran = await scored.rejudge(["--out", link]);
  expect(ran.status).toBe(EXIT.usage);
  expect(ran.stderr).toContain(INSIDE);
  expect(fs.readdirSync(inside)).toEqual([]);
});

test("--out through a link whose target climbs out of another link elsewhere is followed", async () => {
  const scored = await scoredWith([FIXED]);
  const far = path.join(scored.box.root, "far", "a");
  fs.mkdirSync(path.join(far, "b"), { recursive: true });
  fs.mkdirSync(path.join(far, "x"));
  fs.symlinkSync(path.join(far, "b"), path.join(scored.box.root, "other"));
  const link = path.join(scored.box.root, "lnk");
  fs.symlinkSync(["other", "..", "x"].join(path.sep), link);
  for (const out of [link, path.join(link, "new")]) {
    const ran = await scored.rejudge(["--out", out]);
    expect(ran.status, ran.stderr).toBe(EXIT.ok);
  }
  expect(fs.existsSync(path.join(far, "x", "results.json"))).toBe(true);
  expect(fs.existsSync(path.join(far, "x", "new", "results.json"))).toBe(true);
});

test("rejudge refuses a judge harness that keeps its tools, and names --judge-api only", async () => {
  const scored = await scoredWith([judged(RUBRIC)], { replies: [PASS] });
  const before = startsOf(scored.box);
  const ran = await scored.rejudge([JUDGE_HARNESS, "codex"], {
    SKILL_EVALS_BIN_CODEX: scored.box.pi,
  });
  expect(ran.status).toBe(EXIT.usage);
  expect(ran.stderr).toContain("the judge harness codex");
  expect(ran.stderr).toContain("--judge-api");
  expect(ran.stderr).toContain("no --sandbox");
  expect(startsOf(scored.box)).toBe(before);
});

test("a different judge cannot inherit the isolation of a Claude archive", async () => {
  const scored = await scoredWith([judged(RUBRIC)], {
    replies: [PASS],
    flags: ["--isolated", KEEP],
  });
  const record = onlyRecord(scored.out);
  expect(record.caseId).toBe("cases/restate");
  expect(record.workspaceArchive).toBeDefined();
  expect(record.score).toBe(1);
  expect(resultsIn(scored.out).meta.isolated).toBe(true);

  const installed = vi.spyOn(runtime, "cursorRuntime").mockReturnValue({
    url: "file:///unused",
    version: "1.6.0",
  });
  try {
    const before = startsOf(scored.box);
    const { status, stderr } = await scored.rejudge(
      [JUDGE_HARNESS, "cursor", JUDGE_MODEL, "grader"],
      {
        SKILL_EVALS_BIN_CURSOR:
          scored.box.env["SKILL_EVALS_BIN_CLAUDE_CODE"] ?? "",
      },
    );
    const judgeStarts = startsOf(scored.box) - before;
    expect(status, stderr).toBe(EXIT.usage);
    expect(stderr).toContain(
      "--isolated cannot run with the judge harness cursor",
    );
    expect(judgeStarts).toBe(0);
    expect(fs.existsSync(path.join(scored.out, REJUDGED))).toBe(false);
  } finally {
    installed.mockRestore();
  }
});

test("rejudge needs an effective model before a Cursor judge can start", async () => {
  const scored = await scoredWith([judged(RUBRIC)], {
    replies: [PASS],
    extra: { model: "case-actor-model" },
  });
  const peer = vi.spyOn(runtime, "cursorRuntime").mockReturnValue({
    url: "file:///unused",
    version: "1.6.0",
  });
  try {
    const before = startsOf(scored.box);
    const ran = await scored.rejudge([JUDGE_HARNESS, "cursor"], {
      SKILL_EVALS_BIN_CURSOR:
        scored.box.env["SKILL_EVALS_BIN_CLAUDE_CODE"] ?? "",
    });
    expect(ran.status).toBe(EXIT.usage);
    expect(ran.stderr).toContain(
      "cases/restate: the Cursor SDK judge needs an explicit model",
    );
    expect(startsOf(scored.box)).toBe(before);
  } finally {
    peer.mockRestore();
  }
});
