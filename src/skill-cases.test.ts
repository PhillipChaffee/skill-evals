import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { gitRepo, sandbox } from "./testing/sandbox.js";
import type { Sandbox } from "./testing/sandbox.js";
import { writeCase } from "./testing/runs.js";
import { exportSubject } from "./isolate.js";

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

test("skill IDs stay stable as skills and existing project cases are combined", async () => {
  const box = sandbox();
  skill(box, GREET);
  box.write("not-a-skill/evals/broken/case.json", "{");
  expect(await listed(box)).toEqual([ID]);
  skill(box, WRITE);
  skill(box, "format", "nested/text");
  writeCase(box, LEGACY, { id: "existing", checks: CHECKS });
  expect(await listed(box)).toEqual([
    "existing",
    "format/nested/text",
    ID,
    WRITE_ID,
  ]);
  expect(await listed(box, "--case", "greet/*")).toEqual([ID]);
  const shown = await box.cli(["explain", ID]);
  expect(shown.status, shown.stderr).toBe(0);
  expect(shown.stdout).toContain(ID);
  const unknown = await box.cli(["explain", "missing"]);
  expect(unknown.stderr).toContain(ID);
});

test("a standalone skill can also keep its previously recorded cases", async () => {
  const box = sandbox();
  gitRepo(box.root);
  skill(box, ".");
  const id = path.basename(box.root) + "/morning";
  expect(await listed(box)).toEqual([id]);
  writeCase(box, LEGACY, { id: "existing", checks: CHECKS });
  expect(await listed(box)).toEqual(
    [id, "existing"].sort((a, b) => a.localeCompare(b)),
  );
  const nested = path.join(box.root, "evals/morning");
  const run = await box.cli(["list"], {}, nested);
  expect(run.stdout).toContain(id);
});

test("explicit case directories take precedence over discovery and configuration", async () => {
  const box = sandbox();
  skill(box, GREET);
  writeCase(box, "custom", { id: "one", checks: CHECKS });
  box.write(CONFIG, { cases: "custom" });
  expect(await listed(box)).toEqual(["one"]);
  expect(await listed(box, "--cases", GREET + "/evals")).toEqual(["morning"]);
  expect((await box.cli(["init", "two", ...INIT])).status).toBe(0);
  expect(await listed(box)).toEqual(["one", "two"]);
});

test("an existing case cannot silently shadow a skill case", async () => {
  const box = sandbox();
  skill(box, GREET);
  writeCase(box, LEGACY, { id: ID, checks: CHECKS });
  for (const args of [
    ["list"],
    ["explain", ID],
    ["score", "--subject", "none"],
  ]) {
    const result = await box.cli(args);
    expect(result.status).toBe(USAGE);
    expect(result.stderr).toContain("more than one case has the id " + ID);
  }
});

test("init asks for a skill before creating the first case in an empty project", async () => {
  const box = sandbox();
  const made = await box.cli(["init", ID, ...INIT]);
  expect(made.status).toBe(USAGE);
  expect(made.stderr).toContain("skills/greet/SKILL.md");
  expect(fs.existsSync(path.join(box.root, "evals"))).toBe(false);
});

test("init can extend an existing project suite and add cases to a named skill", async () => {
  const box = sandbox();
  writeCase(box, LEGACY, { id: "existing", checks: CHECKS });
  box.write(GREET + "/SKILL.md", INSTRUCTIONS);
  for (const id of ["more", ID]) {
    const made = await box.cli(["init", id, ...INIT]);
    expect(made.status, made.stderr).toBe(0);
  }
  expect(await listed(box)).toEqual(["existing", ID, "more"]);
});

test("init refuses an explicit empty list of case directories", async () => {
  const box = sandbox();
  box.write(CONFIG, { cases: [] });
  const made = await box.cli(["init", ID, ...INIT]);
  expect(made.status).toBe(USAGE);
  expect(made.stderr).toContain("empty list");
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
  box.write("other/evals/data.txt", "unrelated");
  git("add", "skills", "other");
  git("commit", "-qm", "skill with cases");
  for (const commit of [null, git("rev-parse", "HEAD").trim()]) {
    const exported = exportSubject(
      { dir: box.root, repoRoot: box.root, commit },
      [],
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

test("a skill's held-out and ordinary cases keep separate IDs", async () => {
  const box = sandbox();
  skill(box, GREET);
  writeCase(box, GREET + "/holdout", { id: "test", checks: CHECKS });
  box.write(CONFIG, { heldoutCases: GREET + "/holdout" });
  expect(await listed(box)).toEqual([ID]);
  expect(await listed(box, "--heldout")).toEqual([ID, "holdout/test"]);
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

test("local and existing suites can each use their own MCP definition and replies", async () => {
  const box = sandbox();
  box.write("skills/pipeline/SKILL.md", "Look up the status.");
  for (const dir of ["skills/pipeline/evals", LEGACY]) {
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
  const ids = ["failed", "pipeline/failed", "pipeline/running", "running"];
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
  const ran = await box.cli(["run", ...args, "--out", "comparison"]);
  expect(ran.status, ran.stderr).toBe(0);
  expect(ran.stdout).toContain(ID);
  const again = await box.cli(["rejudge", "comparison", "--case", ID]);
  expect(again.status, again.stderr).toBe(0);
  expect(again.stdout).toContain(ID);
});
