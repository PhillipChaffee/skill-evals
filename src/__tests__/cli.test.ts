import { expect, test } from "vitest";
import { COMMANDS } from "../cli.js";
import { sandbox } from "../testing/sandbox.js";
import { toolVersion } from "../run/run-key.js";
import { commandUsage } from "../usage.js";

const USAGE_ERROR = 2;
const ONE_SCREEN = 60;

test("--help, -h and help list every command on stdout, in one screen", async () => {
  const box = sandbox();
  const texts = new Set<string>();
  for (const args of [["--help"], ["-h"], ["help"]]) {
    const result = await box.cli(args);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    texts.add(result.stdout);
  }
  const [help = "", ...others] = texts;
  expect(others, "the three say the same").toEqual([]);
  for (const [name, command] of Object.entries(COMMANDS)) {
    expect(help).toMatch(new RegExp(`^ {2}${name}\\b.*`, "m"));
    expect(help).toContain(command.summary);
  }
  expect(help.split("\n").length).toBeLessThan(ONE_SCREEN);
});

test.each(["--version", "-v"])(
  "%s prints the version of the package",
  async (flag) => {
    const result = await sandbox().cli([flag]);
    expect(result).toMatchObject({
      status: 0,
      stdout: `${toolVersion()}\n`,
      stderr: "",
    });
  },
);

test.each([
  [["scoer"], 'unknown command "scoer": did you mean "score"?'],
  [["help", "rejudg"], 'unknown command "rejudg": did you mean "rejudge"?'],
  [["run", "--rep", "3"], "'--rep' for run: did you mean --reps?"],
  [
    ["score", "--harnes", "pi"],
    "'--harnes' for score: did you mean --harness?",
  ],
  [["score", "--min-delta", "0"], "for score: it applies to run, plan."],
  [["score", "-j", "2"], "'-j' for score. See skill-evals score --help"],
])("the typo %j gets one line, with the closest name", async (args, said) => {
  const result = await sandbox().cli(args);
  expect(result.status).toBe(USAGE_ERROR);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain(said);
  expect(result.stderr.trim().split("\n")).toHaveLength(1);
});

test("score --help lists --subject and not --a, and ends with the subject and config footer", async () => {
  const box = sandbox();
  const result = await box.cli(["score", "--help"]);
  expect(result.status).toBe(0);
  expect(result.stdout).toMatch(/^ {2}--subject <subject>/m);
  expect(result.stdout).not.toMatch(/--a <subject>/);
  expect(result.stdout).toContain("default: the project");
  expect(result.stdout).toContain("A subject is what a run loads");
  expect(result.stdout).toContain("skill-evals.config.json");
  expect((await box.cli(["help", "score"])).stdout).toBe(result.stdout);
  expect(result.stdout).toBe(`${commandUsage("score", COMMANDS)}\n`);
});

test("--help wins over missing values and other flags, for every command", async () => {
  const box = sandbox();
  for (const name of Object.keys(COMMANDS)) {
    for (const args of [
      [name, "--help"],
      [name, "-h"],
      [name, "--model", "--help"],
      [name, "--nonsense", "--help"],
    ]) {
      const result = await box.cli(args);
      expect(result.status, args.join(" ")).toBe(0);
      expect(result.stdout).toContain(`Usage: skill-evals ${name}`);
    }
  }
});

test("help --help exits 0", async () => {
  const result = await sandbox().cli(["help", "--help"]);
  expect(result.status).toBe(0);
  expect(result.stdout).toContain("Usage: skill-evals <command>");
});

test("help of an unknown command exits 2; a bare command line and an unknown command keep their usage errors", async () => {
  const box = sandbox();
  const unknown = await box.cli(["help", "frobnicate"]);
  expect(unknown.status).toBe(USAGE_ERROR);
  expect(unknown.stdout).toBe("");
  expect(unknown.stderr).toMatch(/unknown command "frobnicate"/);
  const bare = await box.cli([]);
  expect(bare.status).toBe(USAGE_ERROR);
  expect(bare.stdout).toBe("");
  expect(bare.stderr).toMatch(/^skill-evals: missing command\n\nUsage: /);
  const other = await box.cli(["frobnicate", "--help"]);
  expect(other.status).toBe(USAGE_ERROR);
  expect(other.stderr).toMatch(/unknown command "frobnicate"/);
});
