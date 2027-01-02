import fs from "node:fs";
import path from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import { loadCases } from "../cases/cases.js";
import type { Case } from "../cases/cases.js";
import cursor from "../harnesses/cursor/index.js";
import * as runtime from "../harnesses/cursor/runtime.js";
import { caseHash, runKey, toolVersion } from "../run/run-key.js";
import type { RunPlan } from "../run/run-plan.js";
import { seenFields } from "../run/run-seen.js";
import { NO_EXCLUSIONS } from "../exclusions.js";
import { resolveSubject } from "../subject/subject.js";
import { gitRepo, sandbox } from "../testing/sandbox.js";
import { SUMMARY } from "../testing/suite.js";

/**
 * Plants a case with every directory a case can have.
 * @returns The sandbox, and a function that loads the case.
 */
function planted() {
  const box = sandbox();
  box.write("cases/evals/one/prompt.md", "say it\n");
  box.write("cases/evals/one/case.json", {
    checks: [SUMMARY],
    fixtures: ["../_shared"],
    home: "home",
  });
  box.write("cases/evals/one/workspace/notes.txt", "notes\n");
  box.write("cases/evals/one/grader/check.sh", "exit 0\n");
  box.write("cases/evals/one/home/.rc", "rc\n");
  box.write("cases/evals/_shared/data.txt", "data\n");
  const load = (): Case =>
    loadCases(path.join(box.root, "cases", "evals"))[0] as Case;
  return { box, load };
}

test("a case hash follows the case file, the directory, the shared fixtures and the grader", () => {
  const { box, load } = planted();
  const base = caseHash(load());
  expect(caseHash(load())).toBe(base);
  const changes: [string, unknown][] = [
    ["cases/evals/one/prompt.md", "say it differently\n"],
    ["cases/evals/one/workspace/notes.txt", "other\n"],
    ["cases/evals/one/grader/check.sh", "exit 1\n"],
    ["cases/evals/one/home/.rc", "other\n"],
    ["cases/evals/_shared/data.txt", "other\n"],
    ["cases/evals/one/workspace/new.txt", "new\n"],
    [
      "cases/evals/one/case.json",
      { checks: [SUMMARY], fixtures: ["../_shared"], home: "home", weight: 2 },
    ],
  ];
  for (const [file, content] of changes) {
    const before = fs.existsSync(path.join(box.root, file))
      ? fs.readFileSync(path.join(box.root, file), "utf8")
      : null;
    box.write(file, content);
    expect(caseHash(load()), file).not.toBe(base);
    if (before === null) fs.rmSync(path.join(box.root, file));
    else box.write(file, before);
    expect(caseHash(load()), file).toBe(base);
  }
});

test("a case hash does not depend on where the checkout is", () => {
  const { box, load } = planted();
  const here = caseHash(load());
  fs.cpSync(
    path.join(box.root, "cases", "evals"),
    path.join(box.root, "moved/cases"),
    {
      recursive: true,
      verbatimSymlinks: true,
    },
  );
  const there = loadCases(path.join(box.root, "moved/cases"))[0] as Case;
  expect(caseHash(there)).toBe(here);
});

test("a link is hashed by its target text and is not followed", () => {
  const { box, load } = planted();
  fs.symlinkSync("notes.txt", path.join(box.root, LINK));
  const first = caseHash(load());
  fs.rmSync(path.join(box.root, LINK));
  fs.symlinkSync("missing.txt", path.join(box.root, LINK));
  expect(caseHash(load())).not.toBe(first);
});

test("a case built by hand, with no directory, still has a hash", () => {
  const { load } = planted();
  const { dir, ...rest } = load();
  expect(dir).toBeDefined();
  expect(caseHash(rest as Case)).toMatch(/^[0-9a-f]{64}$/);
});

const LINK = "cases/evals/one/workspace/link";
const harness = (id: string) => ({ id }) as RunPlan["harness"];
const PLAN = {
  harness: harness("h"),
  subject: { revision: "r1" },
  rep: 1,
  model: "m",
  judge: { harness: harness("j"), model: "jm" },
  decision: null,
  isolated: false,
  lenient: false,
} as unknown as Omit<RunPlan, "caseDef">;

test("the Cursor SDK never gives a matching slot the CLI run key", () => {
  const box = sandbox();
  box.write("greet/evals/trigger/prompt.md", "say hello");
  box.write("greet/evals/trigger/case.json", { checks: [SUMMARY] });
  const [caseDef] = loadCases(path.join(box.root, "greet/evals"), "**", {
    prefix: "greet",
  });
  if (!caseDef) throw new Error("missing fixture case");
  const slot = { ...PLAN, caseDef, bin: process.execPath, harness: cursor };
  const marker = vi.spyOn(runtime, "cursorIdentity").mockReturnValue(undefined);
  const oldKey = runKey({ ...slot, harness: { ...cursor, argvRevision: 1 } });
  marker.mockRestore();
  const sdkKey = runKey(slot);
  const sdkWithoutArgvChange = runKey({
    ...slot,
    harness: { ...cursor, argvRevision: 1 },
  });
  expect(caseDef.id).toBe("greet/trigger");
  expect(oldKey).not.toBe(sdkKey);
  expect(oldKey).not.toBe(sdkWithoutArgvChange);
});

test("the Cursor judge revision changes scoring identity without changing actor inputs or API judging", () => {
  const { load } = planted();
  const plan = {
    ...PLAN,
    caseDef: load(),
    bin: process.execPath,
    subject: { ...PLAN.subject, options: "" },
    judge: { harness: cursor, bin: process.execPath, model: "jm" },
  };
  const revised = {
    ...plan,
    judge: {
      ...plan.judge,
      harness: { ...cursor, argvRevision: cursor.argvRevision + 1 },
    },
  };
  expect(runKey(revised)).not.toBe(runKey(plan));
  expect(seenFields(revised).inputHash).toBe(seenFields(plan).inputHash);
  const judgeApi = { kind: "anthropic", model: "a" } as RunPlan["judgeApi"];
  expect(runKey({ ...revised, judgeApi })).toBe(runKey({ ...plan, judgeApi }));
});

test("a run key changes with every part that decides the result, and with nothing else", () => {
  const { load } = planted();
  const caseDef = load();
  const keyOf = (change: Partial<RunPlan> = {}): string =>
    runKey({ ...PLAN, caseDef, ...change });
  const base = keyOf();
  expect(keyOf()).toBe(base);
  expect(keyOf({ outDir: "elsewhere" })).toBe(base);
  const changed: Partial<RunPlan>[] = [
    { harness: harness("other") },
    { subject: { revision: "r2" } as RunPlan["subject"] },
    { rep: 2 },
    { model: "m2" },
    { model: undefined },
    { judge: { harness: harness("k"), bin: "b", model: "jm" } },
    { judge: { harness: harness("j"), bin: "b", model: "jm2" } },
    { judge: { harness: harness("j") } as RunPlan["judge"] },
    { judgeApi: { kind: "anthropic", model: "a" } as RunPlan["judgeApi"] },
    { decisionModel: "d" },
    { isolated: true },
    { lenient: true },
    { pass: ["X"] },
    { decisionUrl: "https://decide.example" },
    {
      judgeApi: {
        kind: "anthropic",
        model: "a",
        url: "u1",
      } as RunPlan["judgeApi"],
    },
    {
      judgeApi: {
        kind: "anthropic",
        model: "a",
        url: "u2",
      } as RunPlan["judgeApi"],
    },
    {
      judgeApi: {
        kind: "anthropic",
        model: "a",
        url: "u1",
        fallbacks: false,
      } as RunPlan["judgeApi"],
    },
  ];
  const keys = changed.map((change) => keyOf(change));
  expect(new Set([base, ...keys]).size).toBe(changed.length + 1);
  // With a judge API, the harness that would have judged does not matter.
  const api = { kind: "anthropic", model: "a" } as RunPlan["judgeApi"];
  expect(keyOf({ judgeApi: api })).toBe(
    keyOf({
      judgeApi: api,
      judge: { harness: harness("k") } as RunPlan["judge"],
    }),
  );
});

test("the judge's executable counts only when the judge is another harness than the one under test", () => {
  const { box, load } = planted();
  const caseDef = load();
  const judgeBin = box.write("bin/judge", "one\n");
  const keyOf = (change: Partial<RunPlan>): string =>
    runKey({ ...PLAN, caseDef, ...change });
  const other = { harness: harness("j"), bin: judgeBin, model: "jm" };
  const first = keyOf({ judge: other });
  box.write("bin/judge", "a different judge\n");
  expect(keyOf({ judge: other })).not.toBe(first);
  // The same harness judges: its executable is already in the key as the harness under test.
  const same = { harness: harness("h"), bin: judgeBin, model: "jm" };
  const before = keyOf({ judge: same });
  box.write("bin/judge", "changed again\n");
  expect(keyOf({ judge: same })).toBe(before);
  // The API path starts no judge process.
  const api = { kind: "anthropic", model: "a" } as RunPlan["judgeApi"];
  const viaApi = keyOf({ judgeApi: api, judge: other });
  box.write("bin/judge", "and again\n");
  expect(keyOf({ judgeApi: api, judge: other })).toBe(viaApi);
});

test("the passed variables count by name and by the hash of their value", () => {
  const { load } = planted();
  const caseDef = load();
  const keyOf = (): string => runKey({ ...PLAN, caseDef, pass: ["KEY_VAR"] });
  const unset = keyOf();
  vi.stubEnv("KEY_VAR", "one");
  const one = keyOf();
  expect(keyOf()).toBe(one);
  vi.stubEnv("KEY_VAR", "two");
  expect(new Set([unset, one, keyOf()]).size).toBe(3);
  vi.unstubAllEnvs();
});

test("a harness executable that changes in size or time or path changes the key", () => {
  const { box, load } = planted();
  const caseDef = load();
  const bin = box.write("bin/harness", "one\n");
  const keyOf = (path: string): string =>
    runKey({ ...PLAN, caseDef, bin: path });
  const first = keyOf(bin);
  expect(keyOf(bin)).toBe(first);
  box.write("bin/harness", "longer text\n");
  const grown = keyOf(bin);
  fs.utimesSync(bin, 1, 1);
  const touched = keyOf(bin);
  const moved = keyOf(box.write("bin/other", "longer text\n"));
  expect(new Set([first, grown, touched, moved]).size).toBe(4);
  expect(keyOf(path.join(box.root, "bin/missing"))).toMatch(/^[0-9a-f]{64}$/);
});

test("the tool version is the package version", () => {
  const { version } = JSON.parse(
    fs.readFileSync(
      path.join(import.meta.dirname, "../../package.json"),
      "utf8",
    ),
  ) as { version: string };
  expect(toolVersion()).toBe(version);
});

const NOTES = ["one/notes/**"];
const EXTRA = "one/notes/extra.txt";

test("the revision is the content hash of the export for a directory and a ref alike, and none for none", () => {
  const box = sandbox();
  box.write("one/SKILL.md", "first\n");
  box.write(EXTRA, "extra\n");
  const git = gitRepo(box.root);
  const project = { root: box.root, isGitRepo: true, cwd: box.root };
  const revisionOf = (spec: string, globs: string[] = []): string => {
    const subject = resolveSubject("subject", spec, {
      ...project,
      left: { ...NO_EXCLUSIONS, globs },
    });
    onTestFinished(subject.dispose);
    return subject.revision;
  };
  const dir = revisionOf(".");
  expect(revisionOf(".")).toBe(dir);
  expect(revisionOf("none")).toBe("none");
  git("add", "-A");
  git("commit", "-q", "-m", "kit");
  expect(revisionOf("HEAD")).toBe(dir);
  // What the subject excludes is not part of what the agent gets, so it is not part of the revision.
  expect(revisionOf("HEAD", NOTES)).not.toBe(dir);
  expect(revisionOf("HEAD", NOTES)).toBe(revisionOf(".", NOTES));
  // A file beside the skills is not what the agent gets either.
  box.write("run.txt", "output\n");
  expect(revisionOf(".")).toBe(dir);
  const script = path.join(box.root, EXTRA);
  fs.chmodSync(script, 0o755);
  expect(revisionOf(".")).not.toBe(dir);
  fs.chmodSync(script, 0o644);
  expect(revisionOf(".")).toBe(dir);
  box.write("one/SKILL.md", "second\n");
  expect(revisionOf(".")).not.toBe(dir);
});
