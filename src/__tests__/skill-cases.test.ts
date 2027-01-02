import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { gitRepo, sandbox, writeRaw } from "../testing/sandbox.js";
import type { Sandbox } from "../testing/sandbox.js";
import { writeCase } from "../testing/runs.js";
import { exportSubject } from "../isolate.js";

const GREET = "skills/greet";
const WRITE = "skills/write";
const WRITE_ID = "write/morning";
const INSTRUCTIONS = "Say hello.";
const ID = "greet/morning";
const SKILL = "SKILL.md";
const LEGACY = "evals/cases";
const CHECKS = [{ type: "output_contains", text: "hello" }];
const INIT = ["--kind", "outcome"];
const CONFIG = "skill-evals.config.json";
const USAGE = 2;

/**
 * Creates a discoverable skill with one case.
 * @param box - The isolated project.
 * @param dir - The skill folder.
 * @param id - The path below evals.
 */
function skill(box: Sandbox, dir: string, id = "morning"): void {
  box.write(`${dir}/SKILL.md`, INSTRUCTIONS);
  writeCase(box, `${dir}/evals`, { id, checks: CHECKS });
}

/**
 * Reads only the case IDs shown to the user.
 * @param box - The isolated project.
 * @param flags - Additional CLI options.
 * @returns Selected IDs in display order.
 */
async function listed(box: Sandbox, ...flags: string[]): Promise<string[]> {
  const run = await box.cli(["list", ...flags]);
  expect(run.status, run.stderr).toBe(0);
  return [...run.stdout.matchAll(/^- (.+): \d+ checks$/gm)].map(
    (row) => row[1] ?? "",
  );
}

test("skill IDs stay stable as skills are combined", async () => {
  const box = sandbox();
  skill(box, GREET);
  writeRaw(box, "not-a-skill/evals/broken/case.json", "{");
  expect(await listed(box)).toEqual([ID]);
  skill(box, WRITE);
  skill(box, "format", "nested/text");
  expect(await listed(box)).toEqual(["format/nested/text", ID, WRITE_ID]);
  expect(await listed(box, "--case", "greet/*")).toEqual([ID]);
  const shown = await box.cli(["explain", ID]);
  expect(shown.status, shown.stderr).toBe(0);
  expect(shown.stdout).toContain(ID);
  const unknown = await box.cli(["explain", "missing"]);
  expect(unknown.stderr).toContain(ID);
});

test("a project-level evals/cases folder is not read", async () => {
  const box = sandbox();
  writeCase(box, LEGACY, { id: "hello", checks: CHECKS });
  skill(box, GREET);
  expect(await listed(box)).toEqual([ID]);
  const alone = sandbox();
  writeCase(alone, LEGACY, { id: "hello", checks: CHECKS });
  const run = await alone.cli(["list"]);
  expect(run.status, run.stderr).toBe(0);
  expect(run.stdout).toContain("No cases found");
  expect(run.stdout).not.toContain("hello");
});

test("explicit case directories take precedence over discovery and configuration", async () => {
  const box = sandbox();
  skill(box, GREET);
  skill(box, WRITE);
  box.write(CONFIG, { cases: WRITE + "/evals" });
  expect(await listed(box)).toEqual([WRITE_ID]);
  expect(await listed(box, "--cases", GREET + "/evals")).toEqual([ID]);
  expect((await box.cli(["init", "two", ...INIT])).status).toBe(0);
  expect(await listed(box)).toEqual([WRITE_ID, "write/two"]);
});

test("init asks for a skill before creating the first case in an empty project", async () => {
  const box = sandbox();
  const made = await box.cli(["init", ID, ...INIT]);
  expect(made.status).toBe(USAGE);
  expect(made.stderr).toContain("skills/greet/SKILL.md");
  expect(fs.existsSync(path.join(box.root, "evals"))).toBe(false);
});

test("init refuses an explicit empty list of case directories", async () => {
  const box = sandbox();
  box.write(GREET + "/SKILL.md", INSTRUCTIONS);
  box.write(CONFIG, { cases: [] });
  const made = await box.cli(["init", ID, ...INIT]);
  expect(made.status).toBe(USAGE);
  expect(made.stderr).toContain(
    "init cannot use an empty list of case directories",
  );
});

test("init finds the named skill before it has any cases", async () => {
  const box = sandbox();
  box.write(GREET + "/SKILL.md", INSTRUCTIONS);
  const make = await box.cli(["init", ID, ...INIT]);
  expect(make.status, make.stderr).toBe(0);
  expect(make.stdout).toContain("skills/greet/evals/morning/case.json");
  expect((await box.cli(["init", "evening", ...INIT])).status).toBe(0);
  skill(box, WRITE);
  const ambiguous = await box.cli(["init", "other", ...INIT]);
  expect(ambiguous.status).toBe(USAGE);
  expect(ambiguous.stderr).toContain("skill name");
  expect(await listed(box)).toEqual(["greet/evening", ID, WRITE_ID]);
});

test("discovery and init do not follow links to another suite", async () => {
  const box = sandbox();
  skill(box, GREET);
  box.write("skills/linked/SKILL.md", "A second skill.");
  fs.symlinkSync(
    path.join(box.root, GREET, "evals"),
    path.join(box.root, "skills/linked/evals"),
  );
  expect(await listed(box)).toEqual([ID]);
  const made = await box.cli(["init", "linked/other", ...INIT]);
  expect(made.status).toBe(USAGE);
  expect(made.stderr).toContain("symbolic link");
  expect(await listed(box)).toEqual([ID]);
});

test("skill tests stay out of directory and git exports even with no configured exclusions", () => {
  const box = sandbox();
  const git = gitRepo(box.root);
  skill(box, GREET);
  box.write("skills/greet/assets/example.txt", "example");
  writeRaw(box, "other/evals/data.txt", "unrelated");
  git("add", "skills", "other");
  git("commit", "-qm", "skill with cases");
  for (const commit of [null, git("rev-parse", "HEAD").trim()]) {
    const exported = exportSubject(
      { dir: box.root, repoRoot: box.root, commit },
      { exclude: [], include: [], caseSkills: [] },
    );
    try {
      expect(fs.readdirSync(path.join(exported.dir, GREET)).sort()).toEqual([
        SKILL,
        "assets",
      ]);
      expect(
        fs.existsSync(path.join(exported.dir, "other/evals/data.txt")),
      ).toBe(true);
    } finally {
      exported.dispose();
    }
  }
});

test("the command in the approval prompt works for multiple skill folders", async () => {
  const box = sandbox();
  skill(box, GREET);
  skill(box, WRITE);
  const run = await box.cli(["score", "--subject", "none"], {
    NEEDS_APPROVAL: "1",
  });
  expect(run.status).toBe(USAGE);
  expect(run.stderr).toContain("skill-evals list --show-prompts");
  expect(await listed(box, "--show-prompts")).toEqual([ID, WRITE_ID]);
});

test("two skills can each use their own MCP definition and replies", async () => {
  const box = sandbox();
  box.write("skills/pipeline/SKILL.md", "Look up the status.");
  box.write("skills/other/SKILL.md", "Look up the status.");
  for (const dir of ["skills/pipeline/evals", "skills/other/evals"]) {
    box.write(`${dir}/_shared/mcp/ci/status.json`, {
      description: "Read a status.",
      inputSchema: { type: "object" },
    });
    for (const status of ["running", "failed"]) {
      box.write(`${dir}/${status}/prompt.md`, "Check the status.");
      box.write(`${dir}/${status}/case.json`, {
        mcp: ["../_shared/mcp/ci"],
        mcpResponses: { "ci.status": [{ text: status }] },
        checks: CHECKS,
      });
    }
  }
  const ids = [
    "other/failed",
    "other/running",
    "pipeline/failed",
    "pipeline/running",
  ];
  expect(await listed(box)).toEqual(ids);
  const result = await box.cli(["validate"]);
  expect(result.status, result.stdout).toBe(0);
  expect(result.stdout).toContain("4 cases, 0 problems");
});

test("a comparison uses the current skill cases for both revisions and rejudge finds them again", async () => {
  const box = sandbox();
  const git = gitRepo(box.root);
  box.write("skills/greet/SKILL.md", INSTRUCTIONS);
  git("add", "skills");
  git("commit", "-qm", "add skill");
  git("branch", "main");
  skill(box, GREET);
  const args = ["--case", ID, "--reps", "1"];
  const plan = await box.cli(["plan", ...args]);
  expect(plan.status, plan.stderr).toBe(0);
  const ran = await box.cli([
    "run",
    ...args,
    "--allow-identical",
    "--out",
    "comparison",
  ]);
  expect(ran.status, ran.stderr).toBe(0);
  expect(ran.stdout).toContain(ID);
  const again = await box.cli(["rejudge", "comparison", "--case", ID]);
  expect(again.status, again.stderr).toBe(0);
  expect(again.stdout).toContain(ID);
});

/**
 * Runs `list` and expects a usage error.
 * @param box - The isolated project.
 * @param flags - Additional CLI options.
 * @returns What the command printed to stderr.
 */
async function refused(box: Sandbox, ...flags: string[]): Promise<string> {
  const run = await box.cli(["list", ...flags]);
  expect(run.status, run.stdout).toBe(USAGE);
  return run.stderr;
}

test("--cases takes only a skill's evals folder", async () => {
  const box = sandbox();
  skill(box, GREET);
  writeRaw(box, "loose/evals/one/prompt.md", "Hi.");
  for (const dir of [GREET, "loose/evals"]) {
    const stderr = await refused(box, "--cases", dir);
    expect(stderr).toMatch(/^skill-evals: --cases: /);
    expect(stderr).toContain("is not a skill's evals folder");
  }
});

test("the config's cases takes only a skill's evals folder", async () => {
  const box = sandbox();
  writeCase(box, "custom", { id: "one", checks: CHECKS });
  box.write(CONFIG, { cases: "custom" });
  expect(await refused(box)).toContain('skill-evals.config.json "cases"');
});

test("one explicit skill keeps its prefix", async () => {
  const box = sandbox();
  skill(box, GREET);
  skill(box, WRITE);
  expect(await listed(box, "--cases", GREET + "/evals")).toEqual([ID]);
  box.write(CONFIG, { cases: GREET + "/evals" });
  expect(await listed(box)).toEqual([ID]);
});

test("skills can be passed together", async () => {
  const box = sandbox();
  skill(box, ".claude/skills/greet");
  skill(box, WRITE);
  expect(
    await listed(
      box,
      "--cases",
      ".claude/skills/greet/evals,skills/write/evals",
    ),
  ).toEqual([ID, WRITE_ID]);
});

test("two skills of one name are refused", async () => {
  const box = sandbox();
  skill(box, "a/skills/greet");
  skill(box, "b/skills/greet");
  const stderr = await refused(
    box,
    "--cases",
    "a/skills/greet/evals,b/skills/greet/evals",
  );
  expect(stderr).toContain(
    `two skills named "greet" have cases, ${path.join(box.root, "a/skills/greet")} and ${path.join(box.root, "b/skills/greet")}, so`,
  );
});

test("a folder named SKILL.md does not make a skill", async () => {
  const box = sandbox();
  writeCase(box, "fake/evals", { id: "one", checks: CHECKS });
  fs.rmSync(path.join(box.root, "fake", SKILL));
  fs.mkdirSync(path.join(box.root, "fake", SKILL));
  const stderr = await refused(box, "--cases", "fake/evals");
  expect(stderr).toContain("is not a skill's evals folder");
});

test("a skill name that cannot start an id is refused", async () => {
  const box = sandbox();
  skill(box, ".claude/skills/review@2");
  const stderr = await refused(box, "--cases", ".claude/skills/review@2/evals");
  expect(stderr).toContain("the skill folder");
  expect(stderr).toContain("review@2");
});

test("a relative --cases resolves against the current folder", async () => {
  const box = sandbox();
  skill(box, GREET);
  skill(box, WRITE);
  const run = await box.cli(
    ["list", "--cases", "../write/evals"],
    {},
    path.join(box.root, GREET),
  );
  expect(run.status, run.stderr).toBe(0);
  expect(run.stdout).toContain(WRITE_ID);
  expect(run.stdout).not.toContain(ID);
});
