import fs from "node:fs";
import path from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import { NO_EXCLUSIONS } from "../exclusions.js";
import { findProject } from "../project.js";
import { resolveSubject } from "../subject/subject.js";
import type { Sandbox } from "../testing/sandbox.js";
import { gitRepo, sandbox } from "../testing/sandbox.js";

const GREET = "skills/greet";
const SKILL = `${GREET}/SKILL.md`;
const MANIFEST = ".claude-plugin/plugin.json";
const BUILT = `${GREET}/dist/cli.js`;
const TRACKED = "tracked/.env";
const STYLE = "shared/style.md";
const CLI = "dist/cli.js";
const DRAFT = "skills/draft/SKILL.md";
const ENV = ".env";
const SECRET = "TOKEN=x\n";
const HELLO = "say hello\n";
const IGNORE = ".gitignore";
const README = "README.md";
const QUIET = "-qm";
const OUTPUT = "built\n";
const COMMIT = "commit";
const OWN = ".claude/skills/greet/SKILL.md";

/**
 * Resolves the sandbox as the subject, and catches what the command would warn about.
 * @param box - The sandbox.
 * @param more - What the config and the cases say.
 * @param more.globs - `subjectExclude`.
 * @param more.include - `subjectInclude`.
 * @param more.caseSkills - The skills with cases, relative to the sandbox.
 * @returns The files of the subject, the subject, and the warnings.
 */
function exported(
  box: Sandbox,
  more: { globs?: string[]; include?: string[]; caseSkills?: string[] } = {},
) {
  const { caseSkills = [], ...left } = more;
  const warned = vi.spyOn(console, "error").mockReturnValue(undefined);
  try {
    const root = fs.realpathSync.native(box.root);
    const subject = resolveSubject("subject", ".", {
      ...findProject(box.root),
      left: { ...NO_EXCLUSIONS, ...left },
      caseSkills: caseSkills.map((one) => path.join(root, one)),
    });
    onTestFinished(subject.dispose);
    return {
      subject,
      files: [...(subject.image ?? new Map<string, never>()).keys()]
        // The sandbox keeps its fake harnesses here.
        .filter((file) => !file.startsWith("bin/fake-"))
        .sort(),
      warnings: warned.mock.calls.map(([text]) => String(text)).join("\n"),
    };
  } finally {
    warned.mockRestore();
  }
}

/**
 * Plants a virtual environment, whose `python` links out of the project.
 * @param box - The sandbox.
 * @param at - Its directory.
 */
function plantVenv(box: Sandbox, at: string): void {
  box.write(`${at}/pyvenv.cfg`, "home = /usr/bin\n");
  fs.mkdirSync(path.join(box.root, at, "bin"));
  fs.symlinkSync("/usr/bin/env", path.join(box.root, at, "bin/python"));
}

/**
 * Starts a plugin with one committed skill, whose `dist` folder, `.env` and environment git ignores.
 * @returns The sandbox and git in it.
 */
function plugin() {
  const box = sandbox();
  const git = gitRepo(box.root);
  box.write(IGNORE, "dist/\n.env\n.venv/\n");
  box.write(MANIFEST, { name: "kit" });
  box.write(SKILL, HELLO);
  box.write("docs/old.md", "old\n");
  git("add", "-A");
  git(COMMIT, QUIET, "kit");
  return { box, git };
}

test("in a git repository a plugin is the tracked files and the untracked ones that are not ignored", () => {
  const { box, git } = plugin();
  box.write("docs/new.md", "not committed\n");
  box.write(ENV, SECRET);
  box.write("dist/out.js", OUTPUT);
  plantVenv(box, ".venv");
  // Not ignored yet, and still nothing that git should ship.
  box.write("api/.env.local", "TOKEN=y\n");
  box.write("api/.env.example", "TOKEN=\n");
  plantVenv(box, "tools/env");
  box.write(TRACKED, "MODE=demo\n");
  git("add", "-f", TRACKED);
  fs.rmSync(path.join(box.root, "docs/old.md"));
  expect(exported(box).files).toEqual([
    MANIFEST,
    IGNORE,
    "api/.env.example",
    "docs/new.md",
    SKILL,
    TRACKED,
  ]);
});

test("outside a git repository dependencies, caches and .env files stay behind", () => {
  const box = sandbox();
  box.write(MANIFEST, { name: "kit" });
  box.write(SKILL, HELLO);
  box.write(ENV, SECRET);
  box.write(".envrc", "export TOKEN=x\n");
  box.write(".env.example", "TOKEN=\n");
  box.write("lib/__pycache__/a.pyc", "x");
  box.write("lib/node_modules/a/index.js", "x");
  box.write("lib/environment.md", "kept\n");
  plantVenv(box, "lib/py");
  expect(exported(box).files).toEqual([
    MANIFEST,
    ".env.example",
    "lib/environment.md",
    SKILL,
  ]);
});

test("a folder of skills is its skills, and what their links lead to, and nothing of the project around them", () => {
  const box = sandbox();
  const git = gitRepo(box.root);
  box.write(SKILL, HELLO);
  box.write(STYLE, "be kind\n");
  box.write("shared/other.md", "unused\n");
  box.write(README, "project\n");
  fs.symlinkSync("../../shared/style.md", path.join(box.root, GREET, "s.md"));
  fs.symlinkSync("/etc/hostname", path.join(box.root, "elsewhere"));
  git("add", "-A");
  git(COMMIT, QUIET, "project");
  const { files, subject } = exported(box);
  expect(files).toEqual([STYLE, SKILL, `${GREET}/s.md`]);
  box.write(README, "edited\n");
  box.write("run.txt", "output\n");
  expect(subject.sourceChanges()).toEqual([]);
  expect(exported(box).subject.revision).toBe(subject.revision);
  box.write(STYLE, "be brief\n");
  box.write(`${GREET}/new.md`, "new\n");
  expect(subject.sourceChanges()).toEqual([STYLE, `${GREET}/new.md`]);
  expect(exported(box).subject.revision).not.toBe(subject.revision);
});

test("a skills folder that links to another one keeps the link and the skills behind it", () => {
  const box = sandbox();
  box.write(OWN, HELLO);
  box.write(".claude/settings.json", "{}");
  fs.symlinkSync(".claude/skills", path.join(box.root, "skills"));
  const { files, subject } = exported(box);
  expect(files).toEqual([OWN, "skills"]);
  expect(subject.skills).toEqual(["greet"]);
});

test("a project whose only SKILL.md is ignored by git is told so", () => {
  const box = sandbox();
  box.write(SKILL, HELLO);
  box.write(`${GREET}/notes.md`, "x\n");
  box.write(IGNORE, "SKILL.md\n");
  gitRepo(box.root);
  expect(() => exported(box)).toThrow(
    `git ignores ${SKILL}: name it in the config key "subjectInclude"`,
  );
});

test("an ignored file of a skill is named, and subjectInclude brings it in", () => {
  const { box } = plugin();
  box.write(BUILT, OUTPUT);
  const without = exported(box);
  expect(without.files).not.toContain(BUILT);
  expect(without.warnings).toContain(`no run gets ${GREET}/dist: git ignores`);
  expect(without.warnings).toContain("subjectInclude");
  const named = exported(box, { include: [`${GREET}/dist/**`] });
  expect(named.files).toContain(BUILT);
  expect(named.warnings).toBe("");
  expect(named.subject.revision).not.toBe(without.subject.revision);
  // An exclusion says that the user knows, and wins.
  const excluded = exported(box, {
    include: [`${GREET}/dist/**`],
    globs: [`${GREET}/dist`],
  });
  expect(excluded.files).not.toContain(BUILT);
  expect(exported(box, { globs: [`${GREET}/dist`] }).warnings).toBe("");
});

test("the dependencies of a project are not worth a warning, and those of a skill are", () => {
  const { box } = plugin();
  plantVenv(box, ".venv");
  box.write(ENV, SECRET);
  box.write("node_modules/a/index.js", "x");
  expect(exported(box).warnings).toBe("");
  box.write(`${GREET}/node_modules/a/index.js`, "x");
  for (const name of ["a", "b", "c", "d", "e"]) {
    box.write(`${GREET}/dist/${name}.js`, "x");
    box.write(`${name}/dist/o.js`, "x");
  }
  expect(exported(box).warnings).toContain(
    "no run gets a, b, c, d, e and 2 more",
  );
});

test("a link of a skill to an ignored file says what to do", () => {
  const { box } = plugin();
  box.write(CLI, OUTPUT);
  fs.symlinkSync("../../dist/cli.js", path.join(box.root, GREET, "cli.js"));
  expect(() => exported(box)).toThrow(
    /skills\/greet\/cli\.js is a link to dist\/cli\.js, which is left out of the subject; add it to the config key "subjectInclude"/,
  );
  expect(exported(box, { include: [CLI] }).files).toContain(CLI);
});

test("skills with cases in a folder that git ignores are copied as they are on disk", () => {
  const box = sandbox();
  const git = gitRepo(box.root);
  box.write(IGNORE, ".claude/\n");
  box.write(README, "project\n");
  git("add", "-A");
  git(COMMIT, QUIET, "project");
  box.write(OWN, HELLO);
  box.write(".claude/skills/greet/.env", SECRET);
  box.write(".claude/skills/other/SKILL.md", "say bye\n");
  const { files } = exported(box, { caseSkills: [".claude/skills/greet"] });
  expect(files).toEqual([OWN, ".claude/skills/other/SKILL.md"]);
});

test("a skill that git ignores beside tracked ones is copied when it has cases, and named when it has none", () => {
  const { box } = plugin();
  box.write(IGNORE, "skills/draft/\n");
  box.write(DRAFT, "draft\n");
  const without = exported(box);
  expect(without.files).not.toContain(DRAFT);
  expect(without.warnings).toContain("no run gets skills/draft");
  const tested = exported(box, { caseSkills: ["skills/draft"] });
  expect(tested.files).toContain(DRAFT);
  expect(tested.warnings).toBe("");
});

test("a subject whose skills are all ignored says so", () => {
  const box = sandbox();
  const git = gitRepo(box.root);
  box.write(IGNORE, "skills/\n");
  git("add", "-A");
  git(COMMIT, QUIET, "project");
  box.write(SKILL, HELLO);
  expect(() => exported(box)).toThrow(
    /no skills found in \..*; git ignores skills: name it in the config key "subjectInclude"/,
  );
  expect(exported(box, { include: ["skills"] }).files).toEqual([SKILL]);
});

test("a submodule is part of a plugin, and an unrelated checkout inside it is not", () => {
  const { box, git } = plugin();
  for (const at of ["vendor/lib", "scratch/clone"]) {
    box.write(`${at}/a.md`, "a\n");
    box.write(`${at}/.gitignore`, "*.log\n");
    box.write(`${at}/debug.log`, "noise\n");
    const own = gitRepo(path.join(box.root, at));
    own("add", "-A");
    own(COMMIT, QUIET, "own");
  }
  git("add", "vendor/lib");
  const { files, warnings } = exported(box);
  expect(files).toContain("vendor/lib/a.md");
  expect(files).not.toContain("vendor/lib/debug.log");
  expect(files.filter((file) => file.startsWith("scratch/"))).toEqual([]);
  expect(warnings).toContain("scratch/clone");
});
