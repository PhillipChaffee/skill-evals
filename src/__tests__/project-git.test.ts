import fs from "node:fs";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { findProject } from "../project.js";
import { sandbox } from "../testing/sandbox.js";

test("a repository that git refuses to read is a usage error with git's own words", () => {
  const box = sandbox();
  box.write("bad/.git", "gitdir: /nowhere/at/all\n");
  expect(() => findProject(path.join(box.root, "bad"))).toThrow(
    /git cannot read the repository: fatal: not a git repository: \/nowhere/,
  );
  expect(findProject(box.root).isGitRepo).toBe(false);
});

test("without git on PATH a repository is a usage error, and any other folder is a project", () => {
  const box = sandbox();
  fs.mkdirSync(path.join(box.root, "repo/.git"), { recursive: true });
  box.write("repo/deep/a.txt", "a");
  box.write("plain/a.txt", "a");
  vi.stubEnv("PATH", path.join(box.root, "plain"));
  try {
    expect(() => findProject(path.join(box.root, "repo/deep"))).toThrow(
      /is in a git repository, and git was not found on PATH; install git/,
    );
    expect(findProject(path.join(box.root, "plain")).isGitRepo).toBe(false);
  } finally {
    vi.unstubAllEnvs();
  }
});
