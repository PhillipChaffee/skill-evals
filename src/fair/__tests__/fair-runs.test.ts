import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { EXIT } from "../../exit-codes.js";
import { compared, readJson } from "../../testing/delta.js";
import { olden } from "../../testing/olden.js";
import { plantCase, plugin, skillsFolder } from "../../testing/plant.js";
import { readResults, sandbox, tableRow } from "../../testing/sandbox.js";
import type { Sandbox } from "../../testing/sandbox.js";
import { startsOf } from "../../testing/suite.js";

const RESTATE = "cases/restate";
const ROUTES = "cases/routes";
const LOADED = { type: "skill_loaded", skill: "bro" };
// Every run of the fake harness passes it, with a skill or without.
const ANSWERED = { type: "output_contains", text: "prompt" };
const WHY = "A (none) does not have the skill bro";
const NOTE = `(not counted: ${WHY})`;
const REJUDGED = "results.rejudged.json";

/**
 * Compares no skill with a plugin whose agent always loads `bro`, on a case that asks for the skill and for an answer
 * that both sides give.
 * @param box - The sandbox.
 * @param more - Other keys of `compared`.
 * @returns What `compared` returns.
 */
const againstNone = (
  box: Sandbox,
  more: Partial<Parameters<typeof compared>[1]> = {},
) => compared(box, { checks: [LOADED, ANSWERED], a: "none", ...more });

test("a skill that only loads is not called a help against no skill", async () => {
  const { ran, out, results } = await againstNone(sandbox(), {
    flags: ["--report", "md,json,junit,html", "--min-score", "1"],
  });
  expect(ran.status, ran.stderr).toBe(0);
  const row = tableRow(ran.stdout, RESTATE);
  expect(row).toContain("| 1.00 / 1.00 (+0.00) ");
  expect(row).toContain("within noise");
  expect(ran.stdout).not.toContain("helped (");
  expect(row).toContain(`\`skill_loaded bro\` A 0/5, B 5/5 ${NOTE}<br>`);
  expect(ran.stdout).toContain(
    `| ${RESTATE} | 1.00 | 1.00 | non-discriminating |`,
  );
  // The check keeps its own score and reason in the record, with the words for why it does not count.
  const [first] = results?.records ?? [];
  expect(first?.score).toBe(1);
  expect(first?.checks[0]).toMatchObject({ score: 0, notCounted: WHY });
  expect(first?.checks[1]).not.toHaveProperty("notCounted");
  const html = fs.readFileSync(path.join(out, "report.html"), "utf8");
  expect(html).toContain(NOTE);
  const report = readJson(out, "report.json") as { cases: { score: number }[] };
  expect(report.cases.map(({ score }) => score)).toEqual([1, 1]);
  const xml = fs.readFileSync(path.join(out, "report.xml"), "utf8");
  expect(xml).not.toContain("<failure");
});

test("a score of one subject counts the loading", async () => {
  const box = sandbox();
  const plain = plugin(box, "plugin-plain", {});
  const ran = await box.cli([
    ...["score", "--subject", plain, "--reps", "1"],
    ...["--cases", plantCase(box, [LOADED, ANSWERED])],
    ...["--out", path.join(box.root, "results")],
  ]);
  expect(ran.status, ran.stderr).toBe(0);
  const [record] = readResults(path.join(box.root, "results")).records;
  expect(record?.score).toBe(0.5);
  expect(ran.stdout).not.toContain("not counted");
});

test("the loading counts between two versions that both have the skill", async () => {
  const box = sandbox();
  const plain = plugin(box, "plugin-plain", {});
  box.write("plugin-plain/skills/bro/SKILL.md", "# bro\n");
  const { ran } = await againstNone(box, { a: plain });
  expect(tableRow(ran.stdout, RESTATE)).toContain("| 0.50 / 1.00 (+0.50) ");
});

test("the loading does not count against a version from before the skill", async () => {
  const box = sandbox();
  const before = plugin(box, "plugin-before", {});
  const { ran } = await againstNone(box, { a: before });
  expect(tableRow(ran.stdout, RESTATE)).toContain(
    `(not counted: A (${before}) does not have the skill bro)`,
  );
});

test("a case with nothing else to compare is not run, and the others are", async () => {
  const box = sandbox();
  box.write("cases/evals/routes/prompt.md", "route it\n");
  box.write("cases/evals/routes/case.json", { checks: [LOADED] });
  const planned = await box.cli([
    ...["plan", "--a", "none", "--b", plugin(box, "kit", { skill: "bro" })],
    ...["--cases", plantCase(box, [LOADED, ANSWERED]), "--reps", "5"],
  ]);
  expect(planned.stdout).toContain("Runs: 10");
  expect(planned.stdout).toContain("- claude-code cases/routes: nothing to ");
  const { ran, results } = await againstNone(box);
  expect(ran.status, ran.stderr).toBe(0);
  expect(startsOf(box)).toBe(10);
  expect(results?.notApplicable).toEqual([
    {
      harness: "claude-code",
      caseId: ROUTES,
      missing: [],
      reason: `nothing to compare: ${WHY}. To measure this case on one subject, use \`skill-evals score\``,
    },
  ]);
  expect(ran.stdout).toContain(ROUTES);
});

test("a command with nothing to compare stops before it starts a run", async () => {
  const box = sandbox();
  const { ran } = await againstNone(box, { checks: [LOADED] });
  expect(ran.status).toBe(EXIT.usage);
  expect(ran.stderr).toContain("no case can be compared:");
  expect(ran.stderr).toContain("use `skill-evals score`");
  expect(startsOf(box)).toBe(0);
});

test("rejudge gives an earlier directory the rule, with the case files or without them", async () => {
  const box = sandbox();
  const { out } = await againstNone(box);
  olden(out);
  expect(readResults(out).records[0]?.score).toBe(0.5);
  const cases = path.join(box.root, "cases", "evals");
  const again = await box.cli(["rejudge", out, "--cases", cases]);
  expect(again.status, again.stderr).toBe(0);
  const scores = () =>
    (readJson(out, REJUDGED) as ReturnType<typeof readResults>).records.map(
      ({ score }) => score,
    );
  expect(scores()).toEqual(Array.from({ length: 10 }, () => 1));
  expect(again.stdout).toContain(NOTE);
  // A case that is no longer there keeps its check scores, and is counted again all the same.
  fs.renameSync(
    path.join(cases, "restate"),
    path.join(cases, "renamed-restate"),
  );
  fs.rmSync(path.join(out, REJUDGED));
  const kept = await box.cli(["rejudge", out, "--cases", cases]);
  expect(kept.stdout, kept.stderr).toContain(NOTE);
  expect(scores()).toEqual(Array.from({ length: 10 }, () => 1));
});

test("rejudge leaves out an earlier case with nothing to compare, and says why", async () => {
  const box = sandbox();
  const routes = (checks: unknown[]) => {
    box.write("cases/evals/routes/prompt.md", "route it\n");
    box.write("cases/evals/routes/case.json", { checks });
  };
  routes([LOADED, ANSWERED]);
  const { out } = await againstNone(box);
  olden(out);
  routes([LOADED]);
  const cases = path.join(box.root, "cases", "evals");
  const again = await box.cli(["rejudge", out, "--cases", cases]);
  expect(again.status, again.stderr).toBe(0);
  const results = readJson(out, REJUDGED) as ReturnType<typeof readResults>;
  expect(results.notApplicable.map(({ caseId }) => caseId)).toEqual([ROUTES]);
  expect(new Set(results.records.map(({ caseId }) => caseId))).toEqual(
    new Set([RESTATE]),
  );
});

test("--resume counts the reused runs by the rule, and starts nothing", async () => {
  const box = sandbox();
  const { out } = await againstNone(box);
  olden(out);
  const before = startsOf(box);
  const { ran, results } = await againstNone(box, {
    b: path.join(box.root, "plugin-beta"),
    flags: ["--resume", out],
  });
  expect(ran.status, ran.stderr).toBe(0);
  expect(startsOf(box)).toBe(before);
  expect(results?.records.map(({ score }) => score)).toEqual(
    Array.from({ length: 10 }, () => 1),
  );
});

test("show says that the check does not count, and diff that only one side counts it", async () => {
  const box = sandbox();
  const { out } = await againstNone(box);
  const shown = await box.cli(["show", out, RESTATE]);
  expect(shown.stdout).toContain(`skill_loaded bro: 0.00 ${NOTE}`);
  const old = path.join(box.root, "old");
  fs.cpSync(out, old, { recursive: true });
  olden(old);
  const diff = await box.cli(["diff", old, out]);
  expect(diff.stdout).toContain(
    "the scores of B leave out checks that the other side counts, because one subject there could not be held to them: claude-code cases/restate skill_loaded bro",
  );
  const same = await box.cli(["diff", out, out]);
  expect(same.stdout).not.toContain("leave out checks");
});

test("a precondition that only the skill's side can meet guards that side alone", async () => {
  const box = sandbox();
  const { ran, results } = await againstNone(box, {
    b: skillsFolder(box, "mine", { bro: "# bro\n" }),
    checks: [ANSWERED],
    more: { preconditions: [{ type: "skill_available", skill: "bro" }] },
  });
  expect(ran.status, ran.stderr).toBe(0);
  const marks = (label: string) =>
    results?.records
      .filter(({ subject }) => subject === label)
      .map(({ preconditions }) => preconditions?.[0]?.notCounted);
  expect(marks("a")).toEqual(Array.from({ length: 5 }, () => WHY));
  expect(marks("b")).toEqual(Array.from({ length: 5 }, () => undefined));
});
