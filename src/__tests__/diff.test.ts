import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { diffResults } from "../diff/diff.js";
import { renderDiff } from "../diff/diff-render.js";
import { EXIT } from "../exit-codes.js";
import type { Results } from "../evaluate.js";
import { record, results } from "../testing/diff.js";
import { plugin } from "../testing/plant.js";
import { onlyRecord, resultsIn, scoredWith } from "../testing/rejudge.js";

const RESULTS_FILE = "results.json";
const CONTAINS = { type: "output_contains", text: "fixed" };

const WARNINGS = "## Warnings";
const FIXED_NOW = "It is fixed now.";

/**
 * Scores the planted case twice, once with each answer.
 * @param answers - What the agent says in the first and in the second run.
 * @param flags - The flags of `score` for the first and for the second run.
 * @returns The sandbox and the two output directories.
 */
async function twice(
  answers: [string, string],
  flags: [string[], string[]] = [[], []],
) {
  const first = await scoredWith([CONTAINS], {
    answer: answers[0],
    flags: flags[0],
  });
  const other = plugin(first.box, "plugin-other", { answer: answers[1] });
  const b = path.join(first.box.root, "second");
  const ran = await first.box.cli([
    ...["score", "--subject", other, "--cases", first.cases],
    ...["--reps", "1", "--out", b, ...flags[1]],
  ]);
  expect(fs.existsSync(path.join(b, RESULTS_FILE)), ran.stderr).toBe(true);
  return { box: first.box, a: first.out, b };
}

test("diff lists a newly failing check", async () => {
  const { box, a, b } = await twice([FIXED_NOW, "It is broken."]);
  const ran = await box.cli(["diff", a, b]);
  expect(ran.status, ran.stderr).toBe(EXIT.ok);
  expect(ran.stdout).toContain(
    "newly failing: cases/restate: `output_contains",
  );
  expect(ran.stdout).toContain("1.00 -> 0.00");
  expect(ran.stdout).toContain(
    "| cases/restate | 1.00 (1/1) | 0.00 (1/1) | -1.00 |",
  );
  // The two runs loaded different plugins, which is the one thing that differs, and the diff says so.
  expect(ran.stdout).toContain("the revision of subject subject differs");
  expect(ran.stdout.match(/^- the /gm)).toHaveLength(1);
  const back = await box.cli(["diff", path.join(b, RESULTS_FILE), a]);
  expect(back.stdout).toContain("newly passing: cases/restate");
});

test("diff warns when the model differs and --strict exits 2", async () => {
  const { box, a, b } = await twice(
    [FIXED_NOW, FIXED_NOW],
    [
      ["--model", "small"],
      ["--model", "large"],
    ],
  );
  const plain = await box.cli(["diff", a, b]);
  expect(plain.status).toBe(EXIT.ok);
  expect(plain.stdout).toContain(WARNINGS);
  expect(plain.stdout).toContain("the agent model differs: A small; B large");
  expect(plain.stdout.indexOf(WARNINGS)).toBeLessThan(
    plain.stdout.indexOf("## Totals"),
  );
  const strict = await box.cli(["diff", a, b, "--strict"]);
  expect(strict.status).toBe(EXIT.usage);
  expect(strict.stderr).toContain("--strict");
  const same = await box.cli(["diff", a, a, "--strict"]);
  expect(same.status).toBe(EXIT.ok);
});

test("diff takes two results and refuses what is not one", async () => {
  const { box, a } = await twice(["x", "y"]);
  const one = await box.cli(["diff", a]);
  expect(one.status).toBe(EXIT.usage);
  const missing = await box.cli(["diff", a, path.join(box.root, "nowhere")]);
  expect(missing.status).toBe(EXIT.usage);
  expect(missing.stderr).toContain("cannot read the results");
  box.write("odd/results.json", { schemaVersion: 2 });
  const odd = await box.cli(["diff", a, path.join(box.root, "odd")]);
  expect(odd.status).toBe(EXIT.usage);
  expect(odd.stderr).toContain("not the results of skill-evals");
  const stored = JSON.parse(
    fs.readFileSync(path.join(a, RESULTS_FILE), "utf8"),
  ) as object;
  for (const broken of [
    { schemaVersion: 1, records: [{}] },
    { ...stored, records: [{}] },
    { ...stored, subjects: undefined },
  ]) {
    box.write("odd/results.json", broken);
    const part = await box.cli(["show", path.join(box.root, "odd"), "x"]);
    expect(part.status).toBe(EXIT.usage);
    expect(part.stderr).toContain("whole run records");
  }
  // No published version wrote results without meta.
  box.write("bare/results.json", { schemaVersion: 1, records: [] });
  const bare = await box.cli(["diff", a, path.join(box.root, "bare")]);
  expect(bare.status).toBe(EXIT.usage);
  expect(bare.stderr).toContain("expected schemaVersion 1, meta");
});

test("diff matches equal checks by position", () => {
  // Two equal checks: the first passed and still does, the second passed and now fails.
  const a = results([record([1, 1])]);
  const b = results([record([1, 0])]);
  const [one] = diffResults(a, b).sections[0]?.cases ?? [];
  expect(one?.newlyFailing).toHaveLength(1);
  expect(one?.newlyFailing[0]).toMatchObject({ from: 1, to: 0 });
  expect(one?.newlyPassing).toEqual([]);
  // Matched by position, the first of b pairs with the first of a, and so does the second with the second.
  const swapped = diffResults(
    results([record([0, 1])]),
    results([record([1, 0])]),
  ).sections[0]?.cases[0];
  expect(swapped?.newlyFailing).toHaveLength(1);
  expect(swapped?.newlyPassing).toHaveLength(1);
});

test("diff follows two judge checks with one long lead-in when the case reorders them", () => {
  const lead =
    "The answer names the file it changed and the reason for the change, ";
  const judged = (rubrics: string[], scores: number[]) =>
    record(scores, {
      checks: rubrics.map((rubric, index) => ({
        type: "judge",
        rubric: `${lead}${rubric}`,
        weight: 1,
        score: scores[index] ?? null,
      })),
    });
  const a = results([judged(["in one line.", "in plain words."], [1, 0])]);
  const b = results([judged(["in plain words.", "in one line."], [0, 1])]);
  const [one] = diffResults(a, b).sections[0]?.cases ?? [];
  expect(one?.newlyFailing).toEqual([]);
  expect(one?.newlyPassing).toEqual([]);
});

test("a check passes at a mean of 0.5 over the valid runs, and invalid runs do not count", () => {
  const a = results([record([1], { rep: 1 }), record([0], { rep: 2 })]);
  const b = results([
    record([0], { rep: 1 }),
    record([0], { rep: 2 }),
    record([1], { rep: 3, error: "boom" }),
  ]);
  const [one] = diffResults(a, b).sections[0]?.cases ?? [];
  expect(one?.newlyFailing).toHaveLength(1);
  expect(one?.newlyFailing[0]).toMatchObject({ from: 0.5, to: 0 });
});

test("diff warns about other harnesses, tool versions and case hashes", () => {
  const base = results([record([1])]);
  const other = results([record([1], { caseId: "d" })], {
    harnesses: ["h", "g"],
    meta: {
      ...base.meta,
      toolVersion: "2",
      caseHashes: { h: { d: "hash-d" } },
    },
  });
  const warnings = diffResults(base, other).warnings.join("\n");
  expect(warnings).toContain("the harnesses differ: A h; B g, h");
  expect(warnings).toContain("the tool version differs: A 1; B 2");
  expect(warnings).toContain("only in A: h c");
  expect(warnings).toContain("only in B: h d");
  expect(warnings).not.toContain("the case changed");
  const edited = results([record([1])], {
    meta: { ...base.meta, caseHashes: { h: { c: "another" } } },
  });
  expect(diffResults(base, edited).warnings).toEqual([
    "the case changed (its hash differs) in: h c",
  ]);
  const judged = results([record([1])], {
    meta: { ...base.meta, models: { agent: "m", judge: "j", decision: "d" } },
  });
  expect(diffResults(base, judged).warnings.join("\n")).toContain(
    "the judge model differs: A unset; B j",
  );
});

test("diff shows a case on one side only, no valid run, and the change in cost and time", () => {
  const a = results([record([1]), record([1], { caseId: "gone" })]);
  const b = results([
    record([null], { score: null, costUsd: null, durationMs: 4000 }),
    record([1], { caseId: "new", costUsd: 1.5 }),
  ]);
  const found = diffResults(a, b);
  const byId = Object.fromEntries(
    (found.sections[0]?.cases ?? []).map((one) => [one.caseId, one]),
  );
  expect(byId["gone"]?.b).toBeNull();
  expect(byId["new"]?.a).toBeNull();
  expect(byId["c"]?.newlyFailing).toEqual([]);
  expect(found.sections[0]?.totals.a.costUsd).toBe(1);
  expect(found.sections[0]?.totals.b).toMatchObject({
    runs: 2,
    costUsd: 1.5,
    durationMs: 5000,
  });
});

test("the diff of results with no cost says n/a", async () => {
  const { box, a } = await twice(["x", "y"]);
  const stored = resultsIn(a);
  for (const one of stored.records) one.costUsd = null;
  box.write("nocost/results.json", { ...stored, suites: stored.suites });
  const ran = await box.cli(["diff", path.join(box.root, "nocost"), a]);
  expect(ran.status, ran.stderr).toBe(EXIT.ok);
  expect(ran.stdout).toMatch(/\| Cost \| .* \| n\/a \|/);
  expect(onlyRecord(a).costUsd).toBeDefined();
});

test("a label that a suite does not score reads as no score, and a missing hash set as empty", () => {
  const base = results([record([1])]);
  const bare = results([record([1])], {
    suites: [
      {
        harness: "h",
        suite: {},
        cases: [{ id: "c", weight: 1, scores: {}, runs: {} }],
      },
    ],
    meta: {
      ...base.meta,
      models: { agent: null, judge: null, decision: "d" },
      caseHashes: { other: { c: "x" } },
    },
  } as unknown as Partial<Results>);
  const found = diffResults(bare, base);
  expect(found.sections[0]?.cases[0]?.a).toMatchObject({
    score: null,
    runs: { valid: 0, planned: 0 },
  });
  expect(found.warnings.join("\n")).toContain(
    "the agent model differs: A unset; B m",
  );
  expect(found.warnings.join("\n")).toContain("the decision model differs");
  expect(found.warnings.join("\n")).toContain("only in A: other c");
});

test("a diff with a case on one side only and no cost renders absent and n/a", () => {
  const a = results([record([1], { costUsd: null })]);
  const b = results([record([1], { caseId: "d", costUsd: null })]);
  const text = renderDiff(diffResults(a, b), { a: "a", b: "b" });
  expect(text).toContain("| c | 0.50 (1/1) | absent | n/a | n/a | n/a |");
  expect(text).toContain("| d | absent | 0.50 (1/1) | n/a | n/a | n/a |");
  expect(text).toContain("| Cost | n/a | n/a | n/a |");
});

test("diff counts a run's failed attempts in its cost, as summary.json does", () => {
  const retried = record([1], {
    costUsd: 0.5,
    attempts: [{ error: "rate limited", costUsd: 0.25, durationMs: 10 }],
  });
  const plain = results([record([1])]);
  const found = diffResults(plain, results([retried]));
  expect(found.sections[0]?.totals.a.costUsd).toBe(0.5);
  expect(found.sections[0]?.totals.b.costUsd).toBe(0.75);
});

test("diff compares the cost and time of one run, so that more runs at the same price are no change", () => {
  const a = results([record([1])]);
  const b = results([1, 2, 3].map((rep) => record([1], { rep })));
  const text = renderDiff(diffResults(a, b), { a: "a", b: "b" });
  expect(text).toContain("| Cost change per run | Duration change per run |");
  expect(text).toContain("| +0.00 | +$0.0000 | +0.0s |");
  // The totals are totals: three runs cost three times as much.
  expect(text).toContain("| Cost | $0.5000 | $1.5000 | +$1.0000 |");
});

test("a diff of two harnesses names the harness of each case and check", () => {
  const side = (score: number): Results => {
    const one = results([record([score])]);
    const other = results([record([1 - score], { harness: "g" })]);
    return {
      ...one,
      harnesses: ["h", "g"],
      suites: [
        ...one.suites,
        ...other.suites.map((suite) => ({ ...suite, harness: "g" })),
      ],
      records: [...one.records, ...other.records],
    };
  };
  const text = renderDiff(diffResults(side(1), side(0)), { a: "a", b: "b" });
  expect(text).toContain("| Harness | Case |");
  expect(text).toMatch(/^\| h \| c \|/m);
  expect(text).toMatch(/^\| g \| c \|/m);
  expect(text).toContain("- newly failing: h c: `");
  expect(text).toContain("- newly passing: g c: `");
});
