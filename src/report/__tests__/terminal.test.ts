import fs from "node:fs";
import path from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { EXIT } from "../../exit-codes.js";
import { LOADS_BRO, NEVER, WRITES_SUMMARY } from "../../testing/delta.js";
import { compared } from "../../testing/delta.js";
import { plugin } from "../../testing/plant.js";
import { sandbox } from "../../testing/sandbox.js";
import { fitted, wrap } from "../wrap.js";

const RESTATE = "cases/restate";
const ESCAPE = "\u001b[";

/**
 * Makes standard output a terminal until the test ends.
 * @param columns - Its width; 0 for one that does not know it.
 * @param colors - Whether it shows colors.
 */
function terminal(columns: number, colors = false): void {
  const before = Object.getOwnPropertyDescriptors(process.stdout);
  const set = { isTTY: true, columns, hasColors: () => colors };
  for (const [key, value] of Object.entries(set)) {
    Object.defineProperty(process.stdout, key, { value, configurable: true });
    onTestFinished(() => {
      const old = Object.entries(before).find(([name]) => name === key)?.[1];
      Reflect.deleteProperty(process.stdout, key);
      if (old !== undefined) Object.defineProperty(process.stdout, key, old);
    });
  }
}

test("a terminal gets a short report that ends with the verdicts and the next step, and the full one is in a file", async () => {
  const box = sandbox();
  terminal(80);
  const { ran, out } = await compared(box, {
    checks: [LOADS_BRO, WRITES_SUMMARY, NEVER],
    more: { guard: true },
  });
  expect(ran.status, ran.stderr).toBe(0);
  const lines = ran.stdout.trimEnd().split("\n");
  expect(lines.filter((line) => line.length > 80)).toEqual([]);
  expect(ran.stdout).not.toMatch(/^[#|>]/m);
  expect(ran.stdout).not.toContain(ESCAPE);
  const tail = lines.slice(lines.findIndex((l) => l.startsWith("claude-code")));
  expect(tail).toEqual([
    "claude-code                 A     B      Change (95% range)",
    "  cases/restate (guard)  0.33  0.67  +0.33 (+0.13 to +0.33)  helped",
    "      A 0/5, B 5/5  skill_loaded bro",
    "      A 0/5, B 0/5  file_exists out/missing.txt",
    "  Suite                  0.33  0.67  +0.33 (+0.13 to +0.33)  helped",
    "",
    "Full report: results/report.md",
    "See why: skill-evals show results cases/restate",
  ]);
  const full = fs.readFileSync(path.join(out, "report.md"), "utf8");
  expect(full).toContain("# Skill comparison");
  expect(full).toContain("> How to read a verdict");
});

test("a pipe gets the Markdown report, and no file of it", async () => {
  const box = sandbox();
  const { ran, out } = await compared(box, { checks: [LOADS_BRO], reps: 1 });
  expect(ran.stdout).toMatch(/^# Skill comparison\n/);
  expect(ran.stdout).not.toContain("Full report:");
  expect(fs.existsSync(path.join(out, "report.md"))).toBe(false);
});

test("the short report says what a weak verdict means, names the missed bars, and has colors where the terminal does", async () => {
  const box = sandbox();
  terminal(0, true);
  const same = await compared(box, {
    checks: [WRITES_SUMMARY],
    b: plugin(box, "plugin-same", {}),
    flags: ["--min-delta", "0.1"],
  });
  expect(same.ran.status).toBe(EXIT.bar);
  expect(same.ran.stdout).toContain(
    '"within noise": these runs show no clear difference. More runs can: --reps 20.',
  );
  expect(same.ran.stdout).toMatch(
    /\nBelow the pass bar:\n {2}claude-code: suite delta .*\n/,
  );
  expect(same.ran.stderr).not.toContain("below the pass bar");
  expect(same.ran.stdout).toContain("See what the agent did: skill-evals show");
  const few = await compared(box, { checks: [LOADS_BRO], reps: 2 });
  expect(few.ran.stdout).toContain(
    '"too few runs": a verdict needs 5 valid runs on each side. Use --reps 5.',
  );
  // No range: from two runs it would look surer than it is.
  expect(few.ran.stdout).toMatch(/ \+1\.00 {2}too few runs\n/);
  const worse = await compared(box, {
    checks: [LOADS_BRO],
    a: plugin(box, "plugin-old", { skill: "bro" }),
    b: plugin(box, "plugin-new", {}),
  });
  expect(worse.ran.stdout).toContain(`${ESCAPE}31mhurt${ESCAPE}0m`);
});

test("with two harnesses the short report has a table for each, and says which runs do not count", async () => {
  const box = sandbox();
  terminal(200);
  const broken = box.write("bin/broken-pi.sh", "#!/bin/sh\nexit 3\n");
  fs.chmodSync(broken, 0o755);
  box.write("cases/evals/restate/prompt.md", "say it\n");
  box.write("cases/evals/restate/case.json", { checks: [WRITES_SUMMARY] });
  const ran = await box.cli(
    [
      ...["score", "--subject", "none", "--harness", "claude-code,pi"],
      ...["--reps", "2", "--retries", "0", "--out", "out dir"],
    ],
    { SKILL_EVALS_BIN_PI: broken, npm_command: "exec" },
  );
  expect(ran.status).toBe(EXIT.invalid);
  expect(ran.stdout).toMatch(/\nclaude-code {6}Score {2}Valid runs\n/);
  expect(ran.stdout).toMatch(/\npi {15}Score {2}Valid runs\n.* n\/a +0 of 2\n/);
  expect(ran.stdout).toMatch(
    /\nInvalid runs, which do not count: 2 of 4\.\n {2}2x run failed: .*\n/,
  );
  expect(ran.stdout).toMatch(
    /\nTo compare harnesses, use only the one case .*:\n {2}claude-code: 1\.00\n {2}pi: n\/a\n/,
  );
  expect(ran.stdout.trimEnd().split("\n").at(-1)).toBe(
    `See why: npx skill-evals show 'out dir' ${RESTATE}`,
  );
});

test("rejudge ends the same way on a terminal, and names the file that holds its results", async () => {
  const box = sandbox();
  const { out } = await compared(box, { checks: [LOADS_BRO], reps: 1 });
  terminal(80);
  const cases = ["--cases", path.join(box.root, "cases/evals")];
  const ran = await box.cli(["rejudge", out, ...cases]);
  expect(ran.status, ran.stderr).toBe(0);
  expect(ran.stdout.trimEnd().split("\n").slice(-2)).toEqual([
    "Full report: results/report.rejudged.md",
    "See what the agent did: skill-evals show results/results.rejudged.json cases/restate",
  ]);
  expect(fs.existsSync(path.join(out, "report.rejudged.md"))).toBe(true);
  const again = path.join(box.root, "again");
  const other = await box.cli(["rejudge", out, ...cases, "--out", again]);
  expect(other.stdout).toContain("Full report: again/report.md");
  const shown = await box.cli([
    ...["show", path.join(out, "results.rejudged.json"), RESTATE],
  ]);
  expect(shown.status, shown.stderr).toBe(0);
});

test("a long line breaks between words, under its own indent, and a cut says that it is one", () => {
  expect(wrap("  one two three", 9)).toEqual(["  one two", "    three"]);
  expect(wrap("averyverylongword b", 5)).toEqual(["averyverylongword", "  b"]);
  expect(fitted("abcdefgh", 6)).toBe("abc...");
  expect(fitted("abcdef", 6)).toBe("abcdef");
});
