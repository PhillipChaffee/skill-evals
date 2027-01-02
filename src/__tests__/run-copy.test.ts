import fs from "node:fs";
import path from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { copyOf, observe } from "../run/run-copy.js";
import type { Copy } from "../run/run-copy.js";
import type { SessionResult } from "../session/session.js";
import { resolveSubject } from "../subject/subject.js";
import { sandbox } from "../testing/sandbox.js";

const NONE = { created: [], modified: [], deleted: [] };
const copy = (kind: "plugin" | "skills"): Copy => ({
  dir: "/copy",
  changes: () => ({ ...NONE, modified: ["a"] }),
  dispose: () => undefined,
  loaded: { kind, dir: "/copy", skills: [], skillDirs: {} },
  rules: null,
  stripped: { agents: [], skills: [] },
});
const ran = (placedChanges: SessionResult["placedChanges"]) =>
  ({ placedChanges }) as SessionResult;

test("a skills folder is observed only when the placed copies were watched", () => {
  expect(observe(copy("skills"), ran(null)).observed).toBe(false);
  expect(observe(copy("skills"), ran(NONE)).observed).toBe(true);
  expect(observe(copy("plugin"), ran(null)).observed).toBe(true);
  expect(observe(null, ran(null))).toEqual({ changes: null, observed: true });
});

test("the changes of the placed copies join those of the subject copy", () => {
  const placed = { ...NONE, modified: ["greet/SKILL.md"] };
  expect(observe(copy("skills"), ran(placed)).changes?.modified).toEqual([
    "a",
    "greet/SKILL.md",
  ]);
});

test("an edit of a run's copy, or of what is left on disk, never reaches a later run", () => {
  const box = sandbox();
  box.write("kit/x/SKILL.md", "first\n");
  box.write("kit/x/run.sh", "echo hi\n");
  fs.chmodSync(path.join(box.root, "kit/x/run.sh"), 0o755);
  const subject = resolveSubject("subject", path.join(box.root, "kit"), {
    root: box.root,
    cwd: box.root,
    isGitRepo: false,
  });
  onTestFinished(subject.dispose);
  const made = () => {
    const one = copyOf(subject);
    if (one === null) throw new Error("no copy");
    onTestFinished(one.dispose);
    return path.join(one.dir, "x");
  };
  const first = made();
  fs.writeFileSync(path.join(first, "SKILL.md"), "edited\n");
  fs.writeFileSync(path.join(subject.exported ?? "", "x/SKILL.md"), "edited\n");
  const second = made();
  expect(fs.readFileSync(path.join(second, "SKILL.md"), "utf8")).toBe(
    "first\n",
  );
  expect(fs.statSync(path.join(second, "run.sh")).mode & 0o777).toBe(0o755);
});

test("a run gets its copy when the subject is no longer on disk", () => {
  const box = sandbox();
  box.write("kit/x/SKILL.md", "first\n");
  const subject = resolveSubject("subject", path.join(box.root, "kit"), {
    root: box.root,
    cwd: box.root,
    isGitRepo: false,
  });
  subject.dispose();
  expect(fs.existsSync(subject.exported ?? "")).toBe(false);
  const one = copyOf(subject);
  expect(fs.readdirSync(one?.dir ?? "")).toEqual(["x"]);
  one?.dispose();
});
