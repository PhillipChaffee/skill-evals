import fs from "node:fs";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { writeCommit } from "../commit-files.js";
import { NO_EXCLUSIONS } from "../exclusions.js";
import { resolveSubject } from "../subject/subject.js";
import type { Sandbox } from "../testing/sandbox.js";
import { gitRepo, sandbox } from "../testing/sandbox.js";

const SKILL = "skills/greet";
const FILE = `${SKILL}/SKILL.md`;

/**
 * Makes a repository out of files.
 * @param box - Where to write it.
 * @param name - Its folder in the sandbox.
 * @param files - Each file's path and text.
 * @returns Runs git in it.
 */
function repository(box: Sandbox, name: string, files: Record<string, string>) {
  for (const [file, text] of Object.entries(files))
    box.write(`${name}/${file}`, text);
  const git = gitRepo(path.join(box.root, name));
  git("add", "-A");
  git("commit", "-q", "-m", "files");
  return git;
}

/**
 * Makes a project whose skills/greet is a submodule.
 * @param box - Where to write it.
 * @param at - The path of the submodule.
 * @returns Runs git in the project.
 */
function withSubmodule(box: Sandbox, at = SKILL) {
  repository(box, "greet", { "SKILL.md": "---\nname: greet\n---\nhello\n" });
  const git = repository(box, "project", {
    "skills/other/SKILL.md": "---\nname: other\n---\nx\n",
  });
  git(
    "-c",
    "protocol.file.allow=always",
    "submodule",
    "--quiet",
    "add",
    path.join(box.root, "greet"),
    at,
  );
  git("commit", "-q", "-m", "submodule");
  return git;
}

/**
 * Resolves HEAD of the project as the baseline, as a comparison does.
 * @param box - Where the project is.
 * @returns The names of its skills.
 */
function skillsOfHead(box: Sandbox): string[] {
  const root = path.join(box.root, "project");
  const subject = resolveSubject("a", "HEAD", {
    root,
    cwd: root,
    isGitRepo: true,
    left: NO_EXCLUSIONS,
  });
  subject.dispose();
  return subject.skills;
}

test("a skill in a submodule is part of a git ref, and stays so when the submodule is no longer checked out", () => {
  const box = sandbox();
  withSubmodule(box);
  expect(skillsOfHead(box)).toEqual(["greet", "other"]);
  fs.rmSync(path.join(box.root, "project", SKILL), { recursive: true });
  expect(skillsOfHead(box)).toEqual(["greet", "other"]);
});

test("a submodule with skills that was never fetched stops the command, and another one is named in a warning", () => {
  const said = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const box = sandbox();
  withSubmodule(box);
  const unfetched = (): void => {
    for (const gone of [".git/modules", SKILL, "vendor/greet"])
      fs.rmSync(path.join(box.root, "project", gone), {
        recursive: true,
        force: true,
      });
  };
  unfetched();
  expect(() => skillsOfHead(box)).toThrow(
    /--a HEAD: skills\/greet is a submodule.*git submodule update --init -- skills\/greet/,
  );
  const git = gitRepo(path.join(box.root, "project"));
  git("rm", "-q", "--cached", SKILL);
  box.write("project/.gitmodules", "");
  git("add", ".gitmodules");
  git(
    "-c",
    "protocol.file.allow=always",
    "submodule",
    "--quiet",
    "add",
    path.join(box.root, "greet"),
    "vendor/greet",
  );
  git("commit", "-q", "-m", "moved");
  unfetched();
  expect(skillsOfHead(box)).toEqual(["other"]);
  expect(said.mock.calls.flat().join("\n")).toContain(
    "warning: no run gets the files of vendor/greet",
  );
});

test("a commit is written as a checkout writes it", () => {
  const box = sandbox();
  const git = repository(box, "project", {
    ".gitattributes":
      "*.ref export-subst\nskills export-ignore\n*.bat text eol=crlf\n",
    [FILE]: "hello\n",
    "a.ref": "$Format:%H$\n",
    "b.bat": "one\ntwo\n",
    "c d/é.txt": "x\n",
    "run.sh": "#!/bin/sh\n",
  });
  const root = path.join(box.root, "project");
  fs.symlinkSync("run.sh", path.join(root, "link"));
  fs.chmodSync(path.join(root, "run.sh"), 0o755);
  const hook = box.write(
    "project/.git/hooks/post-index-change",
    "#!/bin/sh\ntouch hooked\n",
  );
  git("add", "-A");
  git("commit", "-q", "-m", "more");
  const index = fs.readFileSync(path.join(root, ".git/index"));
  fs.chmodSync(hook, 0o755);
  const into = path.join(box.root, "into");
  fs.mkdirSync(into);
  const head = git("rev-parse", "HEAD");
  expect(writeCommit(root, head, into)).toEqual([]);
  const read = (file: string): string =>
    fs.readFileSync(path.join(into, file), "utf8");
  expect(read(FILE)).toBe("hello\n");
  expect(read("a.ref")).toBe("$Format:%H$\n");
  expect(read("b.bat")).toBe("one\r\ntwo\r\n");
  expect(read("c d/é.txt")).toBe("x\n");
  expect(fs.readlinkSync(path.join(into, "link"))).toBe("run.sh");
  expect(fs.statSync(path.join(into, "run.sh")).mode & 0o111).not.toBe(0);
  expect(fs.readFileSync(path.join(root, ".git/index"))).toEqual(index);
  expect(fs.existsSync(path.join(root, "hooked"))).toBe(false);
  expect(fs.existsSync(path.join(into, "hooked"))).toBe(false);
});
