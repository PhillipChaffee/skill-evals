import fs from "node:fs";
import path from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { loadCases } from "../cases/cases.js";
import claudeCode from "../harnesses/claude-code/index.js";
import cursor from "../harnesses/cursor/index.js";
import type { RulesFile, RulesTarget } from "../harnesses/rules.js";
import { placeRules } from "../harnesses/rules.js";
import type { Harness, RunInput } from "../harnesses/shared.js";
import { rulesClashes } from "../rules-clash.js";
import { session } from "../session/session.js";
import { diffSnapshots, snapshot } from "../snapshot.js";
import { resolveSubject } from "../subject/subject.js";
import { workspaceRules } from "../testing/rules.js";
import { sandbox } from "../testing/sandbox.js";
import { SUMMARY } from "../testing/suite.js";

const mixedTargets = (files: RulesFile[]): RulesTarget[] =>
  files.map((file) =>
    file.role === "rule"
      ? { root: "workspace", path: `.mixed/${file.relative}`, area: ".mixed" }
      : { root: "home", path: ".mixed/AGENTS.md" },
  );

test("mixed-root rule adapters seed workspace rules and forward RunInput.rulesInstalled", async () => {
  const box = sandbox();
  const ruleFile = box.write("subject/rules/r.md", "# rule\n");
  const instFile = box.write("subject/AGENTS.md", "# inst\n");
  box.write("case/workspace/keep.txt", "ok");
  const seen: RunInput[] = [];
  const mixed: Harness = {
    ...claudeCode,
    rulesTargets: mixedTargets,
    installRules: (files, dirs) => placeRules(files, mixedTargets(files), dirs),
    invocation: (input) => {
      seen.push(input);
      return { args: ["-e", "process.stdout.write('')"], env: {} };
    },
  };
  const files: RulesFile[] = [
    { path: ruleFile, relative: "r.md", role: "rule" },
    { path: instFile, relative: "AGENTS.md", role: "instruction" },
  ];
  const ran = await session(
    {
      harness: mixed,
      bin: process.execPath,
      subject: null,
      prompt: "hi",
      timeoutSeconds: 10,
      rules: files,
      layers: {
        fixtureDirs: [],
        workspaceDir: path.join(box.root, "case/workspace"),
        fixtureDir: null,
        graderDir: null,
        homeDir: null,
        turns: null,
        setup: [],
        checks: [],
        env: {},
      },
    },
    (result) => ({
      rulesInstalled: result.rulesInstalled,
      seedHasRule: result.seed.has(".mixed/r.md"),
      changed: diffSnapshots(result.seed, snapshot(result.workspace)),
    }),
  );
  expect(ran.rulesInstalled).toEqual([
    "workspace/.mixed/r.md",
    "home/.mixed/AGENTS.md",
  ]);
  expect(ran.seedHasRule).toBe(true);
  expect(ran.changed.created).toEqual([]);
  expect(seen[0]?.rulesInstalled).toEqual([
    "workspace/.mixed/r.md",
    "home/.mixed/AGENTS.md",
  ]);
});

test("dangling parent and leaf symlinks are detected while explicit followLinks stays honored", () => {
  const box = sandbox();
  box.write("greet/evals/c/prompt.md", "say hello");
  box.write("greet/evals/c/case.json", { home: "home", checks: [SUMMARY] });
  fs.mkdirSync(path.join(box.root, "greet/evals/c/workspace/empty-cfg"), {
    recursive: true,
  });
  fs.mkdirSync(path.join(box.root, "greet/evals/c/home"), { recursive: true });
  fs.symlinkSync("missing", path.join(box.root, "greet/evals/c/home/.claude"));
  fs.symlinkSync(
    "empty-cfg",
    path.join(box.root, "greet/evals/c/workspace/.agent-rules"),
  );
  fs.symlinkSync(
    "empty-cfg",
    path.join(box.root, "greet/evals/c/workspace/.cursor"),
  );
  box.write("kit/greet/SKILL.md", "---\nname: greet\ndescription: d\n---\n");
  box.write("kit/rules/r.md", "# r\n");
  const cases = loadCases(path.join(box.root, "greet/evals"), "**", {
    prefix: "greet",
  });
  const subject = resolveSubject("subject", "kit", {
    cwd: box.root,
    root: box.root,
    isGitRepo: false,
    rules: { rules: "rules", instructionFile: undefined },
  });
  onTestFinished(() => {
    subject.dispose();
  });
  expect(
    rulesClashes([{ harness: claudeCode, cases }], [subject]),
  ).toHaveLength(1);
  expect(rulesClashes([{ harness: workspaceRules, cases }], [subject])).toEqual(
    [],
  );
  expect(rulesClashes([{ harness: cursor, cases }], [subject])).toHaveLength(1);

  const runHome = path.join(box.root, "run-home");
  const runWs = path.join(box.root, "run-ws");
  fs.mkdirSync(path.join(runHome, ".claude/rules"), { recursive: true });
  fs.mkdirSync(runWs, { recursive: true });
  fs.symlinkSync("../nowhere.md", path.join(runHome, ".claude/rules/r.md"));
  const src = box.write("src.md", "rule body");
  expect(() =>
    placeRules(
      [{ path: src, relative: "r.md", role: "rule" }],
      [{ root: "home", path: ".claude/rules/r.md", area: ".claude/rules" }],
      { home: runHome, workspace: runWs },
    ),
  ).toThrow(".claude/rules/r.md already exists in the home");
  expect(fs.existsSync(path.join(runHome, ".claude/nowhere.md"))).toBe(false);
});
