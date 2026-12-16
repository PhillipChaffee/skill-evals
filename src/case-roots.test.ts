import path from "node:path";
import { expect, test } from "vitest";
import { loadSelection } from "./select.js";
import type { Sandbox } from "./testing/sandbox.js";
import { sandbox } from "./testing/sandbox.js";
import {
  broKit,
  loads,
  plantRoot,
  stays,
  triggerCellsIn,
} from "./testing/roots.js";

const USAGE_ERROR = 2;
const BOTH = ["alpha/one", "beta/deep/two"];
const CONFIG = "skill-evals.config.json";
const TWO_RUNS = "1.00 (2 runs)";
const NO_RUNS = "n/a (0 runs)";

const listed = (stdout: string): string[] =>
  [...stdout.matchAll(/^- (.+): \d+ checks$/gm)].map((match) => match[1] ?? "");

/**
 * Scores the planted roots against the plugin whose skill loads, twice for each case.
 * @param box - The sandbox, with `dev` planted.
 * @param flags - More flags.
 * @returns The command's result.
 */
const scored = (box: Sandbox, flags: string[]) =>
  box.cli([
    ...["score", "--subject", broKit(box), "--reps", "2"],
    ...["--cases", path.join(box.root, "dev", "evals"), ...flags],
  ]);

test("two roots load with prefixed ids", async () => {
  const box = sandbox();
  plantRoot(box, "alpha", { one: { checks: loads("bro") } });
  plantRoot(box, "beta", { "deep/two": { checks: loads("bro") } });
  const both = await box.cli([
    ...["list", "--cases", path.join(box.root, "alpha", "evals")],
    ...["--cases", path.join(box.root, "beta", "evals")],
  ]);
  expect(listed(both.stdout)).toEqual(BOTH);
  const commas = await box.cli([
    ...["list", "--cases"],
    `${path.join(box.root, "alpha", "evals")},${path.join(box.root, "beta", "evals")}`,
  ]);
  expect(listed(commas.stdout)).toEqual(BOTH);
  const chosen = await box.cli([
    ...[
      "list",
      "--cases",
      `${path.join(box.root, "alpha", "evals")},${path.join(box.root, "beta", "evals")}`,
    ],
    ...["--case", "beta/**"],
  ]);
  expect(listed(chosen.stdout)).toEqual(["beta/deep/two"]);
});

test("duplicate skill names are refused, and the message names both skill folders", async () => {
  const box = sandbox();
  const x = plantRoot(box, "x/cases", { one: { checks: loads("bro") } });
  const y = plantRoot(box, "y/cases", { two: { checks: loads("bro") } });
  const ran = await box.cli(["list", "--cases", x, "--cases", y]);
  expect(ran.status).toBe(USAGE_ERROR);
  expect(ran.stderr).toContain(path.dirname(x));
  expect(ran.stderr).toContain(path.dirname(y));
  expect(ran.stderr).toContain('two skills named "cases"');
});

test("duplicate ids are refused", () => {
  const box = sandbox();
  const dir = plantRoot(box, "same", { one: { checks: loads("bro") } });
  const twice = [
    { dir, prefix: "same" },
    { dir, prefix: "same" },
  ];
  expect(() => loadSelection(twice, {}, {})).toThrow(
    /more than one case has the id same\/one/,
  );
});

test("the config names the roots as a string or a list", async () => {
  const box = sandbox();
  plantRoot(box, "dev", { one: { checks: loads("bro") } });
  plantRoot(box, "more", { two: { checks: loads("bro") } });
  box.write(CONFIG, { cases: "dev/evals" });
  expect(listed((await box.cli(["list"])).stdout)).toEqual(["dev/one"]);
  box.write(CONFIG, { cases: ["dev/evals", "more/evals"] });
  expect(listed((await box.cli(["list"])).stdout)).toEqual([
    "dev/one",
    "more/two",
  ]);
  box.write(CONFIG, { cases: [1] });
  const bad = await box.cli(["list"]);
  expect(bad.status).toBe(USAGE_ERROR);
  expect(bad.stderr).toContain('"cases" must be a string or a list of strings');
});

test("recall averages the trigger runs", async () => {
  const box = sandbox();
  plantRoot(box, "dev", {
    fires: { kind: "trigger", targets: ["bro"], checks: loads("bro") },
  });
  const ran = await scored(box, []);
  expect(ran.status, ran.stderr).toBe(0);
  expect(triggerCellsIn(ran.stdout, "bro")).toEqual([TWO_RUNS, NO_RUNS]);
});

test("false-trigger rate counts negative cases only", async () => {
  const box = sandbox();
  plantRoot(box, "dev", {
    calm: { kind: "negative", targets: ["bro", "aux"], checks: stays("bro") },
    clear: { kind: "negative", targets: ["bro", "aux"], checks: stays("aux") },
    elsewhere: { kind: "negative", targets: ["bro"], checks: stays("zzz") },
    // These score 0 on skill_not_loaded but are no negative cases, so they do not count.
    loud: { kind: "trigger", targets: ["bro"], checks: stays("bro") },
    plain: { targets: ["bro"], checks: stays("bro") },
  });
  const ran = await scored(box, []);
  expect(ran.status, ran.stderr).not.toBe(USAGE_ERROR);
  expect(triggerCellsIn(ran.stdout, "bro")[1]).toBe(TWO_RUNS);
  expect(triggerCellsIn(ran.stdout, "aux")[1]).toBe("0.00 (2 runs)");
});
