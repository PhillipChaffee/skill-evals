import { expect, test } from "vitest";
import { EXIT } from "../exit-codes.js";
import { progressText } from "../progress.js";
import { dollars } from "../run-cost.js";
import { sandbox } from "../testing/sandbox.js";

test("a misspelled key of a case file is named, also when it is the one for the checks", async () => {
  const box = sandbox();
  box.write("cases/evals/one/prompt.md", "say hi\n");
  box.write("cases/evals/one/case.json", { check: [] });
  const ran = await box.cli(["list"]);
  expect(ran.status).toBe(EXIT.usage);
  expect(ran.stderr).toMatch(
    /unknown key "check" for a case; allowed: .*checks/,
  );
});

test("init without a kind says what each kind is for", async () => {
  const box = sandbox();
  const ran = await box.cli(["init", "greet/one"]);
  expect(ran.status).toBe(EXIT.usage);
  const lines = ran.stderr.trimEnd().split("\n");
  expect(lines[0]).toBe(
    "skill-evals: init needs --kind <kind>. What a case of each kind checks:",
  );
  expect(lines).toContain(
    "  trigger    The skill is loaded for a request that is its job.",
  );
  expect(lines).toContain(
    "  answer     The reply says what the skill says it should.",
  );
  const wrong = await box.cli(["init", "greet/one", "--kind", "unit"]);
  expect(wrong.stderr).toContain('--kind <kind>, not "unit". What');
});

test.each(["test", "eval", "compare", "bench"])(
  "the command %s, which does not exist, leads to run",
  async (word) => {
    const ran = await sandbox().cli([word]);
    expect(ran.status).toBe(EXIT.usage);
    expect(ran.stderr).toContain(
      `unknown command "${word}": did you mean "run"?`,
    );
  },
);

test("the help says which model the first steps use, and how to name a cheaper one", async () => {
  const { stdout } = await sandbox().cli(["--help"]);
  expect(stdout).toContain("use the default model of your agent");
  expect(stdout).toContain("--model haiku");
});

test("less than a cent is not written as nothing", () => {
  expect(dollars(0.0042)).toBe("under $0.01");
  expect(dollars(0.01)).toBe("$0.01");
  expect(dollars(1.234)).toBe("$1.23");
  expect(dollars(0)).toBe("$0.00");
});

test("the line of a reused run has no cost and no time while there is none to tell", () => {
  const reused = { done: 1, total: 4, spentUsd: null, unreported: 0 };
  expect(progressText({ ...reused, etaMs: null })).toBe("[1/4]");
  expect(progressText({ ...reused, etaMs: 2000 })).toBe("[1/4] $? ETA 00:02");
  expect(progressText({ ...reused, etaMs: null, spentUsd: 0.5 })).toBe(
    "[1/4] $0.5000 ETA --:--",
  );
});
