import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { plugin } from "../testing/plant.js";
import { exec, play, scoreSubject, writeCase } from "../testing/runs.js";
import { gitRepo, sandbox } from "../testing/sandbox.js";
import { EXIT } from "../exit-codes.js";

const KIT = "kit";
const SKILL = "kit/skills/x/SKILL.md";
const TREE = "tree.txt";
const EVALS = "cases/evals";

test("a git-ref subject gives every file that the commit tracks, whatever a release archive leaves out", async () => {
  const box = sandbox();
  const repo = path.join(box.root, "repo");
  fs.mkdirSync(repo);
  plugin(box, "repo", {});
  box.write("repo/skills/x/SKILL.md", "x\n");
  box.write("repo/docs/answers.txt", "42\n");
  box.write("repo/.gitattributes", "docs/ export-ignore\n");
  box.write("repo/skill-evals.config.json", { reps: 1 });
  const git = gitRepo(repo);
  git("add", "-A");
  git("commit", "-q", "-m", "plugin");
  writeCase(box, EVALS, {
    id: "look",
    checks: [{ type: "file_matches", path: TREE, pattern: "^x\\n1\\n0\\s*$" }],
  });
  play(box, {
    name: "look",
    id: "look",
    steps: [
      exec(
        `ls "$PLUGIN_DIR/skills" > ${TREE}; ls "$PLUGIN_DIR" | grep -c docs >> ${TREE}; ls "$PLUGIN_DIR" | grep -c skill-evals >> ${TREE}; true`,
      ),
    ],
  });
  const { status, stderr, records } = await scoreSubject(box, {
    subject: "trunk",
    cases: path.join(box.root, "cases", "evals"),
    cwd: repo,
  });
  expect(status, stderr).toBe(0);
  expect(records[0]?.subjectLoaded).toBe(true);
  expect(records[0]?.checks[0]?.score).toBe(1);
});

test("a link in the subject that points outside it is a load error", async () => {
  const box = sandbox();
  const kit = plugin(box, KIT, {});
  box.write(SKILL, "x\n");
  box.write("elsewhere/grader.txt", "g\n");
  fs.symlinkSync("../../elsewhere", path.join(kit, "skills/out"));
  writeCase(box, EVALS, {
    id: "look",
    checks: [{ type: "subject_unchanged" }],
  });
  const { status, stderr } = await scoreSubject(box, {
    subject: kit,
    cases: path.join(box.root, "cases", "evals"),
  });
  expect(status).toBe(2);
  expect(stderr).toMatch(/links outside the subject/);
});

test("every run gets the subject as it was at the start, although a run edits the source", async () => {
  const box = sandbox();
  const kit = plugin(box, KIT, {});
  const skill = box.write(SKILL, "original\n");
  writeCase(box, EVALS, {
    id: "meddle",
    checks: [{ type: "subject_unchanged" }],
  });
  play(box, {
    name: "meddle",
    id: "meddle",
    steps: [exec(`echo more >> "${skill}"`)],
  });
  const { status, stderr } = await scoreSubject(box, {
    subject: kit,
    cases: path.join(box.root, "cases", "evals"),
    reps: 2,
  });
  // The second run would have loaded the edit of the first, had it read the source.
  expect(status, stderr).toBe(EXIT.ok);
  expect(fs.readFileSync(skill, "utf8")).toBe("original\nmore\nmore\n");
  expect(stderr).toContain(
    `skill-evals: warning: the subject changed during the run, and every run used it as it was at the start: ${path.join(kit, "skills/x/SKILL.md")}`,
  );
});

test("the config file of a project-root subject is not part of its copy", async () => {
  const box = sandbox();
  plugin(box, ".", {});
  box.write("skills/x/SKILL.md", "x\n");
  box.write("skill-evals.config.json", { reps: 1 });
  writeCase(box, EVALS, {
    id: "look",
    checks: [{ type: "file_matches", path: TREE, pattern: "^0\\s*$" }],
  });
  play(box, {
    name: "look",
    id: "look",
    steps: [
      exec(`ls -A "$PLUGIN_DIR" | grep -c skill-evals.config > ${TREE}; true`),
    ],
  });
  const { status, stderr, records } = await scoreSubject(box, {
    subject: box.root,
    cases: path.join(box.root, "cases", "evals"),
  });
  expect(status, stderr).toBe(0);
  expect(records[0]?.checks[0]?.score).toBe(1);
});

test("an edit to the skills that the harness found in its home is seen by subject_unchanged", async () => {
  const box = sandbox();
  box.write("mine/greet/SKILL.md", "Say hello.\n");
  writeCase(box, EVALS, {
    id: "edits",
    checks: [{ type: "subject_unchanged" }],
  });
  play(box, {
    name: "edits",
    id: "edits",
    steps: [exec('echo more >> "$HOME/.claude/skills/greet/SKILL.md"')],
  });
  const { records } = await scoreSubject(box, {
    subject: path.join(box.root, "mine"),
    cases: path.join(box.root, "cases", "evals"),
  });
  expect(records[0]?.checks[0]).toMatchObject({
    score: 0,
    reason: "changed: greet/SKILL.md",
  });
  expect(records[0]?.subjectChanges?.modified).toEqual(["greet/SKILL.md"]);
  expect(
    fs.readFileSync(path.join(box.root, "mine/greet/SKILL.md"), "utf8"),
  ).toBe("Say hello.\n");
});
