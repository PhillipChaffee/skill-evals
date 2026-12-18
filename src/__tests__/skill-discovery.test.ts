import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { gitRepo, sandbox, writeRaw } from "../testing/sandbox.js";
import type { Sandbox } from "../testing/sandbox.js";
import { writeCase } from "../testing/runs.js";
import { searchSkillsFolders } from "../skill-cases.js";
import { skillsIn } from "../subject/subject-skills.js";
import { FLAGS } from "../flags/flags.js";

const CLAUDE = ".claude/skills";

const CHECKS = [{ type: "output_contains", text: "hello" }];
const INIT = ["--kind", "outcome"];
const ID = "greet/morning";
const GREET = "skills/greet";
const USAGE = 2;

/**
 * Makes a project in a fresh git repository.
 * @returns The sandbox and the git of its root.
 */
function project(): { box: Sandbox; git: (...args: string[]) => string } {
  const box = sandbox();
  return { box, git: gitRepo(box.root) };
}

/**
 * Plants a skill, with one case unless told otherwise.
 * @param box - The project.
 * @param dir - The skill folder.
 * @param cases - Whether to give it a case.
 */
function skill(box: Sandbox, dir: string, cases = true): void {
  box.write(`${dir}/SKILL.md`, `---\nname: ${path.basename(dir)}\n---\n`);
  if (!cases) return;
  writeCase(box, `${dir}/evals`, { id: "morning", checks: CHECKS });
  // A target that no skill has, so that validate names the subject's skills.
  box.write(`${dir}/evals/morning/case.json`, {
    targets: ["nobody"],
    checks: CHECKS,
  });
}

/**
 * Lists the case IDs the CLI finds.
 * @param box - The project.
 * @param cwd - Where the command runs, relative to the root.
 * @param flags - More flags.
 * @returns The IDs in display order.
 */
async function ids(
  box: Sandbox,
  cwd = ".",
  ...flags: string[]
): Promise<string[]> {
  const run = await box.cli(["list", ...flags], {}, path.join(box.root, cwd));
  expect(run.status, run.stderr).toBe(0);
  return [...run.stdout.matchAll(/^- (.+): \d+ checks$/gm)].map(
    (row) => row[1] ?? "",
  );
}

/**
 * Names the skills that the default subject gives the agent, as validate reports them.
 * @param box - The project.
 * @returns The names, comma separated.
 */
async function subjectSkills(box: Sandbox): Promise<string> {
  const run = await box.cli(["validate"]);
  return /skills of the subject: ([^)]*)\)/.exec(run.stdout)?.[1] ?? run.stdout;
}

/**
 * Commits everything on the branch `main`, the version before the cases.
 * @param git - The git of the project.
 */
function commitMain(git: (...args: string[]) => string): void {
  git("add", "-A");
  git("commit", "-qm", "skills");
  git("branch", "main");
}

test.each([
  "skills",
  CLAUDE,
  ".cursor/skills",
  ".agents/skills",
  ".opencode/skills",
  "plugins/a/skills",
  "packages/web/.claude/skills",
])(
  "cases beside a skill in %s are found from every folder of the project, and the subject loads the skill",
  async (folder) => {
    const { box, git } = project();
    box.write(`${folder}/greet/SKILL.md`, "---\nname: greet\n---\n");
    commitMain(git);
    skill(box, `${folder}/greet`);
    for (const cwd of [".", folder, `${folder}/greet/evals/morning`]) {
      expect(await ids(box, cwd)).toEqual([ID]);
    }
    expect(await subjectSkills(box)).toBe("greet");
    const plan = await box.cli(["plan", "--reps", "1"]);
    expect(plan.status, plan.stderr).toBe(0);
    expect(plan.stdout).toContain("Cases: 1 loaded");
  },
);

test("a skill in the project folder itself is found, as the help of --cases says", async () => {
  const { box } = project();
  skill(box, "greet");
  expect(await ids(box)).toEqual([ID]);
  expect(await subjectSkills(box)).toBe("greet");
  expect(FLAGS.cases.default).toBe(
    "the evals/ folder of every skill at the top of the project or in a folder named skills below it",
  );
});

test.each([
  ["a linked skills folder", CLAUDE, "../skills", "skills"],
  ["a skills folder that is a link", "skills", CLAUDE, CLAUDE],
])("%s is found once, through its real folder", async (...row) => {
  const [, link, target, real] = row;
  const { box } = project();
  skill(box, `${real}/greet`);
  fs.mkdirSync(path.dirname(path.join(box.root, link)), { recursive: true });
  fs.symlinkSync(target, path.join(box.root, link));
  expect(await ids(box)).toEqual([ID]);
  expect(await subjectSkills(box)).toBe("greet");
});

test("a linked skill is not a second copy of the skill", async () => {
  const { box } = project();
  skill(box, GREET);
  fs.mkdirSync(path.join(box.root, CLAUDE), { recursive: true });
  fs.symlinkSync("../../skills/greet", path.join(box.root, CLAUDE, "greet"));
  expect(await ids(box)).toEqual([ID]);
  expect(await subjectSkills(box)).toBe("greet");
});

test("the agent gets the skills beside the ones with cases, and no fixture of the same name elsewhere", async () => {
  const { box, git } = project();
  skill(box, GREET);
  skill(box, "skills/helper", false);
  skill(box, "test/fixtures/skills/greet", false);
  skill(box, "docs/skills/sample", false);
  expect(await ids(box)).toEqual([ID]);
  expect(await subjectSkills(box)).toBe("greet, helper");
  commitMain(git);
  const plan = await box.cli(["plan", "--reps", "1"]);
  expect(plan.status, plan.stderr).toBe(0);
});

test("a skill inside a case's workspace is neither searched nor loaded", async () => {
  const { box } = project();
  skill(box, GREET);
  const workspace = "skills/greet/evals/morning/workspace/skills/other";
  box.write(`${workspace}/SKILL.md`, "x");
  writeRaw(box, `${workspace}/evals/a/case.json`, "{");
  expect(await ids(box)).toEqual([ID]);
  expect(await subjectSkills(box)).toBe("greet");
});

test("two skills of one name that both have cases are an error that names both", async () => {
  const { box } = project();
  skill(box, "examples/skills/greet");
  skill(box, "test/real/skills/greet");
  const run = await box.cli(["list"]);
  expect(run.status).toBe(USAGE);
  expect(run.stderr).toContain('two skills named "greet" have cases');
  expect(run.stderr).toContain(path.join(box.root, "examples/skills/greet"));
  expect(run.stderr).toContain(path.join(box.root, "test/real/skills/greet"));
  expect(await ids(box, ".", "--cases", "examples/skills/greet/evals")).toEqual(
    [ID],
  );
});

test("check gives the same advice as list for two skills of one name that both have cases", async () => {
  const { box } = project();
  skill(box, GREET);
  skill(box, ".cursor/skills/greet");
  const remedy =
    "rename one skill folder, or choose one with --cases <skill>/evals or the config key cases";
  const listed = await box.cli(["list"]);
  expect(listed.stderr).toContain(remedy);
  const checked = await box.cli(["check"]);
  expect(checked.status).toBe(USAGE);
  expect(checked.stderr).toContain('two skills named "greet" that have cases');
  expect(checked.stderr).toContain(remedy);
  expect(checked.stderr).not.toContain("subjectExclude");
});

test("a skill of the same name without cases can still be left out with subjectExclude", async () => {
  const { box } = project();
  skill(box, GREET);
  skill(box, ".cursor/skills/helper");
  skill(box, ".cursor/skills/greet", false);
  const checked = await box.cli(["check"]);
  expect(checked.status).toBe(USAGE);
  expect(checked.stderr).toContain(
    'holds two skills named "greet": skills/greet and .cursor/skills/greet; rename one, or leave one out with the config key subjectExclude',
  );
});

test.each(["shared", "..shared"])(
  "a linked skills folder that leads inside the subject, to %s, loads its skills, also those without cases",
  async (target) => {
    const { box } = project();
    skill(box, `${target}/helper`, false);
    fs.symlinkSync(target, path.join(box.root, "skills"));
    skill(box, `${CLAUDE}/greet`);
    expect(await ids(box)).toEqual([ID]);
    expect(await subjectSkills(box)).toBe("greet, helper");
  },
);

test("only the subject's skills folders follow a link, and only to a folder inside the subject", () => {
  const box = sandbox();
  box.write("project/shared/helper/SKILL.md", "x");
  box.write("outside/far/SKILL.md", "x");
  const project = path.join(box.root, "project");
  fs.symlinkSync("shared", path.join(project, "skills"));
  fs.symlinkSync("../outside", path.join(project, "away"));
  const linked = path.join(project, "skills");
  expect(skillsIn(linked)).toEqual([]);
  expect(skillsIn(linked, project)).toEqual([
    ["helper", path.join(linked, "helper")],
  ]);
  expect(skillsIn(path.join(project, "away"), project)).toEqual([]);
});

test("skills and skills folders sort by code unit, the same on every machine", () => {
  const box = sandbox();
  for (const dir of [
    "alpha/skills/b",
    "Zeta/skills/a",
    "skills/beta",
    "skills/Alpha",
  ]) {
    box.write(`${dir}/SKILL.md`, "x");
  }
  expect(
    searchSkillsFolders(box.root).map((dir) => path.relative(box.root, dir)),
  ).toEqual(["", "Zeta/skills", "alpha/skills", "skills"]);
  expect(skillsIn(path.join(box.root, "skills")).map(([name]) => name)).toEqual(
    ["Alpha", "beta"],
  );
  box.write("skills/Beta/SKILL.md", "x");
  expect(skillsIn(path.join(box.root, "skills")).map(([name]) => name)).toEqual(
    ["Alpha", "Beta", "beta"],
  );
});

test("init writes a skill's first case at the top and deep in the project", async () => {
  const { box } = project();
  skill(box, GREET, false);
  skill(box, "packages/web/.claude/skills/deploy", false);
  const top = await box.cli(["init", ID, ...INIT]);
  expect(top.status, top.stderr).toBe(0);
  expect(top.stdout).toContain("skills/greet/evals/morning/case.json");
  const deep = await box.cli(
    ["init", "deploy/first", ...INIT],
    {},
    path.join(box.root, "packages/web"),
  );
  expect(deep.status, deep.stderr).toBe(0);
  expect(deep.stdout).toContain(
    "packages/web/.claude/skills/deploy/evals/first/case.json",
  );
  expect(await ids(box)).toEqual(["deploy/first", ID]);
});

test("init picks the one skill of a name that has cases, and stops when none or both do", async () => {
  const { box } = project();
  skill(box, GREET, false);
  skill(box, "test/fixtures/skills/greet", false);
  const both = await box.cli(["init", "greet/one", ...INIT]);
  expect(both.status).toBe(USAGE);
  expect(both.stderr).toContain('more than one skill named "greet"');
  expect(fs.existsSync(path.join(box.root, "skills/greet/evals"))).toBe(false);
  expect(
    fs.existsSync(path.join(box.root, "test/fixtures/skills/greet/evals")),
  ).toBe(false);
  const chosen = await box.cli([
    ...["init", "greet/one", ...INIT],
    ...["--cases", "skills/greet/evals"],
  ]);
  expect(chosen.status, chosen.stderr).toBe(0);
  const again = await box.cli(["init", "greet/two", ...INIT]);
  expect(again.status, again.stderr).toBe(0);
  expect(again.stdout).toContain(path.join("skills/greet/evals/two"));
});

test("with no case anywhere, list says so", async () => {
  const { box } = project();
  skill(box, `${CLAUDE}/greet`, false);
  const run = await box.cli(["list"]);
  expect(run.status, run.stderr).toBe(0);
  expect(run.stdout).toContain("No cases found");
});

test("a checkout nested in the project, such as a worktree, is another project and is not searched", async () => {
  const { box, git } = project();
  skill(box, `${CLAUDE}/greet`);
  commitMain(git);
  git("worktree", "add", "-q", ".claude/worktrees/side", "main");
  skill(box, `.claude/worktrees/side/${CLAUDE}/greet`);
  expect(await ids(box)).toEqual([ID]);
  expect(await ids(box, ".claude/worktrees/side")).toEqual([ID]);
});

test("a ref from before the skills folder is refused before any run", async () => {
  const { box, git } = project();
  commitMain(git);
  skill(box, `${CLAUDE}/greet`);
  const run = await box.cli(["plan", "--a", "main", "--reps", "1"]);
  expect(run.status).toBe(USAGE);
  expect(run.stderr).toContain("--a main");
  expect(run.stderr).toContain("no skills found");
});

test("the search lists the project, then each skills folder in path order, and skips what it must", () => {
  const box = sandbox();
  for (const dir of [
    "skills/a",
    "b/skills/c",
    `${CLAUDE}/d`,
    "node_modules/x/skills/e",
    "nested/skills/f",
    "skills/a/skills/g",
  ]) {
    box.write(`${dir}/SKILL.md`, "x");
  }
  box.write("nested/.git", "gitdir: elsewhere");
  fs.symlinkSync("skills", path.join(box.root, "linked"));
  expect(
    searchSkillsFolders(box.root).map((dir) => path.relative(box.root, dir)),
  ).toEqual(["", CLAUDE, "b/skills", "skills"]);
});
