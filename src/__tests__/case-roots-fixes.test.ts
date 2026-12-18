import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { rootsOf } from "../cases/case-roots.js";
import { triggerHeading, triggerTable } from "../report/trigger.js";
import { requireExposable } from "../sandbox-masks.js";
import { sandbox } from "../testing/sandbox.js";
import { broKit, loads, plantRoot } from "../testing/roots.js";
import { caseOf, evaluationOf, runOf } from "../testing/trigger-eval.js";

const USAGE_ERROR = 2;

test("an evals folder listed twice, or inside another, is a usage error that says how to fix it, links included", async () => {
  const box = sandbox();
  const dev = plantRoot(box, "outer", { a: { checks: loads("bro") } });
  const twice = await box.cli(["list", "--cases", dev, "--cases", dev]);
  expect(twice.status).toBe(USAGE_ERROR);
  expect(twice.stderr).toContain(
    `the evals folder ${dev} is listed twice; name each skill's evals folder once`,
  );
  const link = path.join(box.root, "alias", "evals");
  fs.mkdirSync(path.dirname(link));
  fs.symlinkSync(dev, link);
  expect(() => rootsOf({ cases: [dev, link] })).toThrow(
    `the evals folder ${dev} is listed twice, also as ${link}; name each skill's evals folder once`,
  );
  box.write("outer/evals/inner/SKILL.md", "A skill inside another's evals.");
  const inner = plantRoot(box, "outer/evals/inner", {
    b: { checks: loads("bro") },
  });
  const nested = `the evals folder ${inner} is inside the evals folder ${dev}, so its cases would be found twice; move the skill ${path.dirname(inner)} out of ${dev}`;
  const ran = await box.cli(["list", "--cases", dev, "--cases", inner]);
  expect(ran.status).toBe(USAGE_ERROR);
  expect(ran.stderr).toContain(nested);
  expect(() => rootsOf({ cases: [inner, dev] })).toThrow(nested);
  for (const message of [twice.stderr, ran.stderr]) {
    expect(message).not.toContain("cases directories");
  }
  const apart = plantRoot(box, "apart", { c: { checks: loads("bro") } });
  expect(rootsOf({ cases: [dev, apart] })).toHaveLength(2);
});

test("an evals folder under a folder of another whose name starts with two dots is inside it", () => {
  const box = sandbox();
  const dev = plantRoot(box, "outer", { a: { checks: loads("bro") } });
  const inner = plantRoot(box, "outer/evals/..x/beta", {
    b: { checks: loads("bro") },
  });
  expect(() => rootsOf({ cases: [dev, inner] })).toThrow(
    `the evals folder ${inner} is inside the evals folder ${dev}`,
  );
});

test("a check with anyOf counts for each named skill that the case targets, and never for an unnamed target", () => {
  const cases = [caseOf("t", { kind: "trigger", targets: ["bro", "oth"] })];
  const records = [
    runOf({ caseId: "t", harness: "h" }, [
      { type: "skill_loaded", anyOf: ["bro", "zzz"], score: 1 },
    ]),
  ];
  const table = triggerTable(evaluationOf(["h"], cases, records));
  expect(table?.body.map(([skill, recall]) => [skill, recall])).toEqual([
    ["bro", "1.00 (1 run)"],
    ["oth", "n/a (0 runs)"],
  ]);
});

test("the heading names the subject when more than one ran", () => {
  const one = { ...evaluationOf(["h"], [], []), subjects: [{}] };
  expect(triggerHeading(one as never)).toBe("Trigger recall by target skill");
  const two = { ...one, subjects: [{}, {}] };
  expect(triggerHeading(two as never)).toBe(
    "Trigger recall by target skill (subject subject)",
  );
});

test("validate lints every variant and every root, and finds a broken one", async () => {
  const box = sandbox();
  box.write("dev/evals/tone/prompt.md", "x\n");
  box.write("dev/evals/tone/case.json", {
    checks: loads("bro"),
    variants: [{ id: "secret", prompt: "Run the benchmark now." }],
  });
  plantRoot(box, "held", { fine: { checks: loads("bro") } });
  box.write("held/evals/fine/prompt.md", "Please test this.\n");
  box.write("held/evals/bad@name/prompt.md", "x\n");
  const ran = await box.cli([
    ...["validate", "--subject", "none"],
    ...["--cases", path.join(box.root, "dev", "evals")],
    ...["--cases", path.join(box.root, "held", "evals")],
  ]);
  expect(ran.status).toBe(USAGE_ERROR);
  expect(ran.stdout).toMatch(/^warning dev\/tone@secret: .*benchmark/m);
  expect(ran.stdout).toMatch(/^warning held\/fine: .*test/m);
  expect(ran.stdout).toMatch(/^problem held\/bad@name/m);
});

test("--resume warns once when the recorded runs name the cases of a skill this command leaves out", async () => {
  const box = sandbox();
  const dev = plantRoot(box, "dev", { a: { checks: loads("bro") } });
  const held = plantRoot(box, "held", { b: { checks: loads("bro") } });
  const out = path.join(box.root, "out");
  const base = ["score", "--subject", broKit(box), "--reps", "1"];
  const first = await box.cli([
    ...base,
    ...["--cases", dev, "--cases", held, "--out", out],
  ]);
  expect(first.status, first.stderr).toBe(0);
  const again = await box.cli([...base, "--cases", dev, "--resume", out]);
  expect(again.status, again.stderr).toBe(0);
  const lines = again.stderr
    .split("\n")
    .filter((line) => line.includes("recorded runs name cases not selected"));
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain(
    "1 recorded runs name cases not selected, such as held/b;",
  );
});

test("each skill's folder name must be fit for an id, and sandboxExpose may not touch a root", async () => {
  const box = sandbox();
  const odd = plantRoot(box, "a@b", { a: { checks: loads("bro") } });
  const ok = plantRoot(box, "ok", { b: { checks: loads("bro") } });
  const ran = await box.cli(["list", "--cases", `${odd},${ok}`]);
  expect(ran.status).toBe(USAGE_ERROR);
  expect(ran.stderr).toContain("rename the skill folder");
  const usr = fs.realpathSync("/usr");
  const expose = (paths: string[], roots: string[]) => () => {
    requireExposable(paths, roots);
  };
  expect(expose(["/usr/share"], [usr])).toThrow(
    /holds a cases directory, or is inside one/,
  );
  expect(expose(["/usr"], ["/usr/share"])).toThrow(/holds a cases directory/);
  expect(expose(["/etc"], [usr])).not.toThrow();
});

test("list names a missing root and still lists the others", async () => {
  const box = sandbox();
  const dev = plantRoot(box, "dev", { a: { checks: loads("bro") } });
  box.write("gone/SKILL.md", "A skill whose evals folder is gone.");
  const gone = path.join(box.root, "gone", "evals");
  const ran = await box.cli(["list", "--cases", dev, "--cases", gone]);
  expect(ran.status, ran.stderr).toBe(0);
  expect(ran.stdout).toContain(
    `- cannot read the evals folder ${gone} (ENOENT); create a case in it with skill-evals init <skill>/<case>`,
  );
  expect(ran.stdout).not.toContain("the directory does not exist");
  expect(ran.stdout).toContain("- dev/a: 1 checks");
});
