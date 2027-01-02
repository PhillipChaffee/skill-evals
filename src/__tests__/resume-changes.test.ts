import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { sandbox } from "../testing/sandbox.js";
import { linesIn, plantSuite, startsOf } from "../testing/suite.js";

const JUDGE = "--judge-model";
const OUT = "results";
const USAGE = 2;

/**
 * Plants a skill and two cases that the fake harness passes, and makes their runs once.
 * @param flags - More options of that first command.
 * @returns The sandbox, the output directory, and how to run another command on the same cases.
 */
async function finished(...flags: string[]) {
  const box = sandbox();
  const cases = plantSuite(box, ["alpha", "bravo"]);
  box.write("kit/one/SKILL.md", "first\n");
  const out = path.join(box.root, OUT);
  const command = (name: string, ...more: string[]) =>
    box.cli([
      ...[name, "--subject", path.join(box.root, "kit"), "--cases", cases],
      ...["--reps", "1", ...more],
    ]);
  const first = await command("score", "--out", out, ...flags);
  expect(first.status, first.stderr).toBe(0);
  return { box, out, command };
}

test("a resume with another judge stops before an agent starts, and leads to rejudge", async () => {
  const { box, out, command } = await finished(JUDGE, "judge-one");
  const before = linesIn(out);
  for (const name of ["score", "plan"]) {
    const ran = await command(name, "--resume", out, JUDGE, "judge-two");
    expect(ran.status, ran.stderr).toBe(USAGE);
    expect(ran.stderr).toContain("2 recorded runs would start the agent again");
    expect(ran.stderr).toContain("was judge-one in the harness under test");
    expect(ran.stderr).toContain(`skill-evals rejudge ${out}`);
  }
  expect(startsOf(box)).toBe(2);
  expect(linesIn(out)).toEqual(before);
});

test("a resume says which skill, case and setting changed, with the number of lost runs, and goes on", async () => {
  const { box, out, command } = await finished("--model", "m1");
  box.write("kit/one/SKILL.md", "second\n");
  box.write("suite/evals/alpha/prompt.md", "Another question.\n");
  const ran = await command("score", "--resume", out, "--model", "m2");
  expect(ran.status, ran.stderr).toBe(0);
  const warning = ran.stderr.indexOf(
    "2 recorded runs cannot be used again and will be made, and paid for, once more. Changed: the model (was m1, now m2); the files of subject; the case suite/alpha.",
  );
  expect(warning, ran.stderr).toBeGreaterThan(-1);
  expect(warning).toBeLessThan(ran.stderr.indexOf("score 1.00"));
  expect(startsOf(box)).toBe(4);
});

test("a resume names another version of the tool and of the harness", async () => {
  const { out, command } = await finished();
  const file = path.join(out, "results.json");
  const results = JSON.parse(fs.readFileSync(file, "utf8")) as {
    meta: { toolVersion: string; harnessVersions: Record<string, string> };
  };
  results.meta.toolVersion = "0.0.9";
  for (const id of Object.keys(results.meta.harnessVersions)) {
    results.meta.harnessVersions[id] = "old";
  }
  fs.writeFileSync(file, JSON.stringify(results));
  const runs = path.join(out, "results.jsonl");
  fs.writeFileSync(
    runs,
    fs.readFileSync(runs, "utf8").replaceAll(/"key":"[^"]*"/g, '"key":"other"'),
  );
  const ran = await command("score", "--resume", out);
  expect(ran.stderr).toMatch(
    /Changed: the version of skill-evals \(was 0\.0\.9, now [^)]+\); the version of [\w-]+ \(was old, now /,
  );
});

test("a resume says so when the earlier results do not tell what changed", async () => {
  const { out, command } = await finished("--model", "m1");
  fs.writeFileSync(path.join(out, "results.json"), "{");
  const ran = await command("score", "--resume", out, "--model", "m2");
  expect(ran.status, ran.stderr).toBe(0);
  expect(ran.stderr).toContain("results.json does not tell what changed");
});

test("a resume that changes nothing, or only adds runs, says nothing of it", async () => {
  const { box, out, command } = await finished();
  const more = await command("score", "--resume", out, "--reps", "2");
  expect(more.status, more.stderr).toBe(0);
  expect(more.stderr).not.toContain("recorded run");
  expect(startsOf(box)).toBe(4);
});
