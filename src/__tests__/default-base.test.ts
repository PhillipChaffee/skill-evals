import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { EXIT } from "../exit-codes.js";
import type { Sandbox } from "../testing/sandbox.js";
import { gitRepo, readResults, sandbox } from "../testing/sandbox.js";
import { startsOf } from "../testing/suite.js";

const SKILL = "skills/greet/SKILL.md";
const SUMMARY = { type: "file_exists", path: "out/summary.txt" };
const KIND = "say hello, kindly\n";
const DRY = "--dry-run";
const COMMIT = ["commit", "-q", "-m", "state"];

/**
 * Writes the skill `greet` with one case.
 * @param box - Where to write it.
 */
function plantGreet(box: Sandbox): void {
  box.write(SKILL, "say hello\n");
  box.write("skills/greet/evals/morning/prompt.md", "say hello\n");
  box.write("skills/greet/evals/morning/case.json", { checks: [SUMMARY] });
}

/**
 * Plants a repository with one committed skill that has a case.
 * @param branch - The name of its only branch.
 * @returns The sandbox and git in it.
 */
function repo(branch: string) {
  const box = sandbox();
  const git = gitRepo(box.root);
  git("branch", "-m", branch);
  plantGreet(box);
  box.write(".gitignore", "bin/\nresults/\nhome/\ntmp/\n");
  git("add", "skills", ".gitignore");
  git(...COMMIT);
  return { box, git };
}

/**
 * Runs the comparison with no subject flag.
 * @param box - The repository.
 * @param flags - More flags.
 * @returns The command's result, and the specs of the subjects it ran.
 */
async function ran(box: Sandbox, ...flags: string[]) {
  const out = path.join(box.root, "results");
  const result = await box.cli(["run", "--reps", "1", "--out", out, ...flags]);
  const specs = fs.existsSync(path.join(out, "results.json"))
    ? readResults(out).subjects.map(({ spec }) => spec)
    : [];
  return { ...result, specs };
}

test.each(["main", "master", "trunk"])(
  "run with no flags compares with the only branch, %s",
  async (branch) => {
    const { box } = repo(branch);
    box.write(SKILL, KIND);
    const { status, stderr, specs } = await ran(box);
    expect(status, stderr).toBe(EXIT.ok);
    expect(specs[0]).toBe(branch);
  },
);

test("the branch that the remote calls its default wins, as a local branch when there is one", async () => {
  const { box, git } = repo("main");
  git("update-ref", "refs/remotes/origin/develop", "HEAD");
  git(
    "symbolic-ref",
    "refs/remotes/origin/HEAD",
    "refs/remotes/origin/develop",
  );
  box.write(SKILL, KIND);
  const plan = async () => (await box.cli(["run", DRY, "--reps", "1"])).stdout;
  expect(await plan()).toContain("a = origin/develop,");
  git("branch", "develop");
  expect(await plan()).toContain("a = develop,");
});

test("a skill that the default branch does not have is compared with no skill, and one line says so", async () => {
  const { box, git } = repo("main");
  git("rm", "-rq", "--cached", "skills");
  git(...COMMIT);
  const { status, stderr, specs } = await ran(box);
  expect(status, stderr).toBe(EXIT.ok);
  expect(specs[0]).toBe("none");
  expect(stderr).toContain(
    "skill-evals: main has no skill yet, so A is no skill (--a none)\n",
  );
  // A branch that the user names must hold what the user says.
  const named = await box.cli(["run", "--a", "main", "--reps", "1"]);
  expect(named.status).toBe(EXIT.usage);
  expect(named.stderr).toContain("--a main: no skills found");
});

test("outside a git repository, and before the first commit, the baseline is no skill", async () => {
  const box = sandbox();
  plantGreet(box);
  const outside = await box.cli(["run", DRY]);
  expect(outside.stdout).toContain("a = none,");
  expect(outside.stderr).toContain("is not in a git repository, so A is no");
  gitRepo(box.root)("update-ref", "-d", "HEAD");
  const empty = await box.cli(["run", DRY]);
  expect(empty.stdout).toContain("a = none,");
  expect(empty.stderr).toContain("the repository has no commit yet, so A is");
});

test("a repository with no branch to start from says what to pass", async () => {
  const { box, git } = repo("one");
  git("branch", "two");
  const { status, stderr } = await box.cli(["run", DRY]);
  expect(status).toBe(EXIT.usage);
  expect(stderr).toContain("pass --a <branch, commit or directory>");
  expect(stderr).toContain("fetch-depth: 0");
});

test("a comparison of the same skills stops before any run, unless --allow-identical says to go on", async () => {
  const { box } = repo("main");
  // What changed is beside the skills, so both sides would load the same.
  box.write("README.md", "new\n");
  for (const flags of [[], [DRY]]) {
    const { status, stderr } = await ran(box, ...flags);
    expect(status).toBe(EXIT.usage);
    expect(stderr).toMatch(/a \(main\) and b \(.*\) hold the same skills/);
    expect(stderr).toContain("--allow-identical");
  }
  expect(startsOf(box)).toBe(0);
  const forced = await ran(box, "--allow-identical");
  expect(forced.status, forced.stderr).toBe(EXIT.ok);
  expect(forced.specs).toHaveLength(2);
});

test("a clone of one feature branch is not compared with itself", async () => {
  const { box, git } = repo("main");
  git("checkout", "-q", "-b", "feat");
  box.write(SKILL, KIND);
  git("commit", "-q", "-am", "feat");
  git("checkout", "-q", "main");
  const clone = path.join(box.root, "clone");
  git(
    "clone",
    "-q",
    "--single-branch",
    "-b",
    "feat",
    `file://${box.root}`,
    clone,
  );
  const { status, stderr } = await box.cli(["run", DRY], {}, clone);
  expect(status).toBe(EXIT.usage);
  expect(stderr).toContain("no default branch was found to compare with");
});
