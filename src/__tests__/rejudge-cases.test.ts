import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { loadCases } from "../cases/cases.js";
import { EXIT } from "../exit-codes.js";
import cursor from "../harnesses/cursor/index.js";
import { inputHash } from "../input-hash.js";
import { planRejudge } from "../rejudge/rejudge-plan.js";
import type { RunPlan } from "../run/run-plan.js";
import { seenFields } from "../run/run-seen.js";
import { plantLookup } from "../testing/mcp.js";
import { scoreSubject } from "../testing/runs.js";
import { sandbox } from "../testing/sandbox.js";
import {
  FIXED,
  NEVER,
  REJUDGED,
  judged,
  plantOther,
  resultsIn,
  scoreInto,
  scoredWith,
} from "../testing/rejudge.js";

const STORED = "results/results.json";

test("legacy Cursor records with or without a hash stay unchanged", async () => {
  const scored = await scoredWith([FIXED]);
  const { box, out } = scored;
  box.write("greet/evals/trigger/prompt.md", "say hello");
  box.write("greet/evals/trigger/case.json", { checks: [FIXED] });
  const load = () =>
    loadCases(path.join(box.root, "greet/evals"), "**", { prefix: "greet" });
  const all = load();
  const [caseDef] = all;
  const stored = resultsIn(out);
  const [original] = stored.records;
  if (!caseDef || !original) throw new Error("missing fixture");
  const model = "gemini-4-neon";
  const plan = {
    caseDef,
    harness: cursor,
    model,
    subject: { options: "" },
  } as RunPlan;
  const oldHash = inputHash(caseDef, { harness: cursor.id, model });
  const { inputHash: sdkHash } = seenFields(plan);
  expect(oldHash).not.toBe(sdkHash);
  expect(
    seenFields({
      ...plan,
      judge: { harness: cursor, bin: "node", model: "different" },
    }).inputHash,
  ).toBe(sdkHash);
  const record = { ...original, harness: cursor.id, caseId: caseDef.id };
  delete record.inputHash;
  const verdict = (hash: string | undefined, caseId = caseDef.id, live = all) =>
    planRejudge(
      {
        ...stored,
        model,
        records: [
          {
            ...record,
            caseId,
            ...(hash !== undefined && { inputHash: hash }),
          },
        ],
      },
      { all: live, harnesses: [{ harness: cursor }], selection: {} },
    ).verdicts[0];
  expect(verdict(oldHash)?.kind).toBe("keep");
  expect(verdict(undefined)?.kind).toBe("keep");
  expect(verdict(sdkHash)?.kind).toBe("rescore");
  expect(verdict(sdkHash, "trigger")?.kind).toBe("keep");
  box.write("greet/evals/trigger/case.json", { checks: [NEVER] });
  expect(verdict(sdkHash, caseDef.id, load())?.kind).toBe("rescore");
  box.write("greet/evals/trigger/prompt.md", "say goodbye");
  expect(verdict(sdkHash, caseDef.id, load())?.kind).toBe("keep");
});

test("rejudge preserves an MCP recording whose playback inputs cannot be verified", async () => {
  const box = sandbox();
  const cases = plantLookup(box);
  const out = path.join(box.root, "results");
  const scored = await scoreSubject(box, { subject: "none", cases, out });
  expect(scored.status, scored.stderr).toBe(EXIT.ok);
  const stored = resultsIn(out);
  const [record] = stored.records;
  expect(record?.score).toBe(1);
  box.write(STORED, {
    ...stored,
    records: [{ ...record, inputHash: undefined }],
  });
  box.write("cases/evals/lookup/case.json", {
    mcp: ["./mcp/tracker"],
    mcpResponses: { "tracker.get_issue": [{ text: "different" }] },
    checks: [NEVER],
  });
  const ran = await box.cli(["rejudge", out, "--cases", cases]);
  expect(ran.status, ran.stderr).toBe(EXIT.ok);
  expect(ran.stderr).toContain(
    "not re-scored: the case changed beyond its checks",
  );
  expect(resultsIn(out, REJUDGED).records[0]?.score).toBe(1);
});

test("a case missing from the cases directory keeps its records and is listed", async () => {
  const scored = await scoredWith([FIXED]);
  plantOther(scored, [FIXED]);
  const both = await scoreInto(scored, "both");
  fs.rmSync(path.join(scored.cases, "other"), { recursive: true });
  scored.rewrite([NEVER]);
  const ran = await scored.box.cli(["rejudge", both, "--cases", scored.cases]);
  expect(ran.stderr).toContain(
    "cases/other subject1: kept unchanged: the case is not in the cases directory",
  );
  const done = resultsIn(both, REJUDGED);
  const byCase = Object.fromEntries(
    done.records.map((one) => [one.caseId, one.score]),
  );
  expect(byCase).toEqual({ "cases/other": 1, "cases/restate": 0 });
  expect(done.suites[0]?.cases.map((one) => one.id)).toEqual([
    "cases/other",
    "cases/restate",
  ]);
  expect(ran.stdout).toContain("other");
});

test("--case limits the re-scoring and keeps the other cases as they were", async () => {
  const scored = await scoredWith([FIXED]);
  plantOther(scored, [FIXED]);
  const both = await scoreInto(scored, "both");
  scored.rewrite([NEVER]);
  plantOther(scored, [NEVER]);
  const ran = await scored.box.cli([
    "rejudge",
    both,
    "--cases",
    scored.cases,
    "--case",
    "cases/restate",
  ]);
  expect(ran.status, ran.stderr).toBe(EXIT.ok);
  const byCase = Object.fromEntries(
    resultsIn(both, REJUDGED).records.map((one) => [one.caseId, one.score]),
  );
  expect(byCase).toEqual({ "cases/other": 1, "cases/restate": 0 });
});

test("a case that no longer applies to the harness keeps its records and is listed", async () => {
  const scored = await scoredWith([FIXED]);
  plantOther(scored, [FIXED]);
  const both = await scoreInto(scored, "both");
  scored.box.write("cases/evals/other/case.json", {
    checks: [NEVER],
    requires: ["bin:nothing-of-the-sort"],
  });
  const ran = await scored.box.cli(["rejudge", both, "--cases", scored.cases]);
  expect(ran.stderr).toContain(
    "cases/other subject1: kept unchanged: the case does not apply to claude-code now",
  );
  const done = resultsIn(both, REJUDGED);
  expect(done.records.map((one) => one.score)).toEqual([1, 1]);
});

test("rejudge refuses results of a harness this version does not know", async () => {
  const scored = await scoredWith([FIXED]);
  const stored = resultsIn(scored.out);
  scored.box.write(STORED, { ...stored, harnesses: ["ghost"] });
  const ran = await scored.rejudge();
  expect(ran.status).toBe(EXIT.usage);
  expect(ran.stderr).toContain("the harness ghost");
});

test("rejudge refuses results without meta", async () => {
  const scored = await scoredWith([FIXED]);
  const stored = resultsIn(scored.out);
  scored.box.write(STORED, { ...stored, meta: undefined });
  const ran = await scored.rejudge();
  expect(ran.status).toBe(EXIT.usage);
  expect(ran.stderr).toContain("lack the meta");
});

test("a judged check needs the harness or a judge to ask", async () => {
  const scored = await scoredWith([FIXED]);
  scored.rewrite([judged("It names the fix.")]);
  const ran = await scored.rejudge([], {
    SKILL_EVALS_BIN_CLAUDE_CODE: "/nonexistent",
  });
  expect(ran.status).toBe(EXIT.usage);
  expect(ran.stderr).toContain("a judged check needs the harness claude-code");
});

test("a run with no transcript file named is kept and listed", async () => {
  const scored = await scoredWith([FIXED]);
  const stored = resultsIn(scored.out);
  const [record] = stored.records;
  scored.box.write(STORED, {
    ...stored,
    records: [{ ...record, transcriptFile: null }],
  });
  scored.rewrite([NEVER]);
  const ran = await scored.rejudge();
  expect(ran.stderr).toContain("has no transcript file");
});

test("a run of the none subject is re-scored without a subject to compare", async () => {
  const scored = await scoredWith([FIXED]);
  const none = path.join(scored.box.root, "none");
  await scored.box.cli([
    ...["score", "--subject", "none", "--cases", scored.cases],
    ...["--reps", "1", "--out", none],
  ]);
  scored.rewrite([NEVER]);
  const ran = await scored.box.cli(["rejudge", none, "--cases", scored.cases]);
  expect(ran.status, ran.stderr).toBe(EXIT.ok);
  expect(resultsIn(none, REJUDGED).records[0]?.score).toBe(0);
});

test("rejudge of a none run keeps the live score of subject_unchanged", async () => {
  const scored = await scoredWith([{ type: "subject_unchanged" }]);
  const none = path.join(scored.box.root, "none");
  await scored.box.cli([
    ...["score", "--subject", "none", "--cases", scored.cases],
    ...["--reps", "1", "--out", none],
  ]);
  const live = resultsIn(none).records[0];
  expect([live?.checks[0]?.score, live?.score]).toEqual([1, 1]);
  const ran = await scored.box.cli(["rejudge", none, "--cases", scored.cases]);
  expect(ran.status, ran.stderr).toBe(EXIT.ok);
  const again = resultsIn(none, REJUDGED).records[0];
  expect([again?.checks[0]?.score, again?.score]).toEqual([1, 1]);
});
