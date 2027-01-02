import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, onTestFinished, test } from "vitest";
import {
  expectPackedCursor,
  supportsCursor,
} from "../testing/packed-cursor.js";
import { expectCursorAcceptance } from "../testing/packed-cursor-acceptance.js";
import { expectPackedJudge } from "../testing/packed-cursor-judge.js";
import { expectPackedMcp } from "../testing/packed-cursor-mcp.js";
import {
  DUMMY_KEY,
  expectCursorWorker,
  installCursorPeer,
} from "../testing/packed-install.js";
import { fakeHarness } from "../testing/sandbox.js";

const packageDir = path.resolve(import.meta.dirname, "../..");
const TIMEOUT_MS = 120_000;

const npm = (cwd: string, ...args: string[]): string =>
  execFileSync("npm", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });

let templateRoot = "";
let templateProject = "";
let tarballFiles: string[] = [];

beforeAll(() => {
  templateRoot = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "pack-tpl-")),
  );
  templateProject = path.join(templateRoot, "project");
  fs.mkdirSync(templateProject);
  const packed = npm(
    packageDir,
    "pack",
    "--json",
    "--pack-destination",
    templateRoot,
  );
  const listing = packed.slice(packed.search(/^\[$/m));
  const [tarball] = JSON.parse(listing) as [
    { filename: string; files: { path: string }[] },
  ];
  npm(templateProject, "init", "-y");
  const flags = ["--no-audit", "--no-fund", "--offline"];
  npm(
    templateProject,
    "install",
    ...flags,
    path.join(templateRoot, tarball.filename),
  );
  tarballFiles = tarball.files.map((file) => file.path);
}, TIMEOUT_MS);

afterAll(() => {
  if (templateRoot) fs.rmSync(templateRoot, { recursive: true, force: true });
});

/**
 * Clones the installed template project into an isolated temp root, preserving `.bin` relative symlinks.
 * @returns The isolated project directory, tarball file list, executable path, and shell-like runner.
 */
function cloneInstalled() {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "pack-")),
  );
  onTestFinished(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });
  const project = path.join(root, "project");
  fs.cpSync(templateProject, project, {
    recursive: true,
    verbatimSymlinks: true,
  });
  const env = {
    PATH: process.env["PATH"],
    HOME: root,
    CURSOR_API_KEY: DUMMY_KEY,
    SKILL_EVALS_BIN_CLAUDE_CODE: fakeHarness,
    SKILL_EVALS_STATE_DIR: path.join(root, "state"),
  };
  const run = (command: string, ...args: string[]) =>
    spawnSync(command, args, { cwd: project, encoding: "utf8", env });
  const bin = path.join(project, "node_modules/.bin/skill-evals");
  return { project, files: tarballFiles, run, bin };
}

test("the packed tarball holds compiled code, examples, schemas, docs, and imports cleanly", () => {
  const { project, files, run, bin } = cloneInstalled();
  for (const wanted of [
    "dist/bin.js",
    "dist/index.d.ts",
    "dist/harnesses/cursor/worker.js",
    "dist/mcp/mock-server.js",
    "examples/skills/demo/evals/hello/case.json",
    "examples/skills/greet/SKILL.md",
    "examples/skills/greet/evals/morning/case.json",
    "examples/skills/pipeline-status/evals/_shared/mcp/gitlab-user/get_pipeline.json",
    "examples/graders/text-metrics.mjs",
    "schema/case.schema.json",
    "schema/config.schema.json",
    "docs/src/content/docs/reference/checks.md",
  ]) {
    expect(files).toContain(wanted);
  }
  expect(files.some((file) => file.includes("node_modules/@cursor"))).toBe(
    false,
  );
  expect(files).not.toContain("test/cursor/skill-evals.config.json");
  expect(fs.existsSync(path.join(project, "node_modules/@cursor"))).toBe(false);
  const unshipped =
    /^src\/|\.test\.|testing|^dist\/docs\/|^(?!examples\/).*\.ts$(?<!\.d\.ts)/;
  expect(files.filter((file) => unshipped.test(file))).toEqual([]);
  const allowed =
    /^(dist\/|examples\/|schema\/|docs\/src\/content\/docs\/|README\.md$|LICENSE$|CHANGELOG\.md$|package\.json$)/;
  expect(files.filter((file) => !allowed.test(file))).toEqual([]);

  const list = run(bin, "list");
  expect(list.status, list.stderr).toBe(0);
  expect(list.stdout).toMatch(/claude-code.*cursor.*pi.*opencode.*codex/s);

  const script =
    'process.argv[1] = "not-a-file"; import("skill-evals").then((api) => console.log(Object.keys(api).sort().join()))';
  const imported = run(process.execPath, "-e", script);
  expect(imported.status, imported.stderr).toBe(0);
  expect(imported.stdout.trim(), imported.stderr).toBe(
    "EXIT,HARNESSES,evaluate,exitCodeOf,loadCases",
  );
});

test("the declarations compile in a strict project that has no @types/node", () => {
  const { project, run } = cloneInstalled();
  fs.writeFileSync(
    path.join(project, "index.mts"),
    'import { evaluate } from "skill-evals";\nexport const run: typeof evaluate = evaluate;\n',
  );
  const compiled = run(
    process.execPath,
    path.join(packageDir, "node_modules/typescript/bin/tsc"),
    ...["--noEmit", "--strict", "--module", "nodenext", "--target", "es2022"],
    ...["--skipLibCheck", "false", "index.mts"],
  );
  expect(compiled.stdout).toBe("");
  expect(compiled.status, compiled.stderr).toBe(0);
});

test("the packaged mock server serves queued replies and rejects invalid server names", () => {
  const { project } = cloneInstalled();
  const tool = path.join(project, "mock/tracker");
  fs.mkdirSync(tool, { recursive: true });
  fs.writeFileSync(
    path.join(tool, "get.json"),
    JSON.stringify({ description: "d", inputSchema: {} }),
  );
  const caseFile = path.join(project, "mock/case.json");
  fs.writeFileSync(
    caseFile,
    JSON.stringify({
      mcp: ["./tracker"],
      mcpResponses: {
        "tracker.get": [{ text: "waiting {{id}}" }, { text: "ok {{id}}" }],
      },
    }),
  );
  const call = (id: number) =>
    JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name: "get", arguments: { id: "7" } },
    });
  const bin = path.join(project, "node_modules/.bin/skill-evals-mcp-mock");
  const mock = spawnSync(bin, ["tracker", tool, caseFile], {
    input: `${call(1)}\n${call(2)}\n`,
    encoding: "utf8",
  });
  expect(mock.status, mock.stderr).toBe(0);
  expect(
    [...mock.stdout.matchAll(/"text":"([^"]+)"/g)].map((m) => m[1]),
  ).toEqual(["waiting 7", "ok 7"]);
  const invalid = spawnSync(bin, ["tracker__other", tool, caseFile], {
    input: "",
    encoding: "utf8",
  });
  expect(invalid.status, invalid.stderr).toBe(1);
  expect(invalid.stderr).toMatch(/invalid server name/i);
});

test("the packed CLI scores a Claude Code case from an isolated project", () => {
  const { project, run, bin } = cloneInstalled();
  const caseDir = path.join(project, "skills/say/evals/hello");
  fs.mkdirSync(caseDir, { recursive: true });
  fs.writeFileSync(path.join(project, "skills/say/SKILL.md"), "Say hello.");
  fs.writeFileSync(path.join(caseDir, "prompt.md"), "say hello\n");
  const checks = [{ type: "file_exists", path: "out/summary.txt" }];
  fs.writeFileSync(path.join(caseDir, "case.json"), JSON.stringify({ checks }));
  const scored = run(
    bin,
    "score",
    "--subject",
    "none",
    "--harness",
    "claude-code",
    "--reps",
    "1",
    "--out",
    "results",
    "--yes",
  );
  expect(scored.status, scored.stderr).toBe(0);
  expect(scored.stdout).toMatch(
    /^Suite score: 1\.00 \(1 of 1 cases, 1 of 1 runs\)$/m,
  );
  expect(fs.existsSync(path.join(project, "results/results.json"))).toBe(true);
});

test(
  "the packed Cursor worker enforces peer resolution, subjects, and sandbox confinement",
  () => {
    const { project, run, bin } = cloneInstalled();
    const cwd = path.join(project, "case-cwd");
    fs.mkdirSync(cwd, { recursive: true });
    expectPackedCursor({ project, run, bin }, () => {
      expectCursorWorker(project, cwd);
    });
    expect(
      fs.existsSync(path.join(project, "node_modules/@cursor/sdk/index.mjs")),
    ).toBe(true);
  },
  TIMEOUT_MS,
);

test.skipIf(!supportsCursor)(
  "the packed Cursor judge runs in its own isolated project",
  () => {
    const { project, run } = cloneInstalled();
    installCursorPeer(project, "1.6.0");
    expectPackedJudge(project, run);
    expect(fs.existsSync(path.join(project, "skill-evals.config.json"))).toBe(
      false,
    );
  },
  TIMEOUT_MS,
);

test.skipIf(!supportsCursor)(
  "the packed Cursor MCP harness runs in its own isolated project",
  () => {
    const { project, run } = cloneInstalled();
    installCursorPeer(project, "1.6.0");
    expectPackedMcp(project, run);
    expect(fs.existsSync(path.join(project, "skill-evals.config.json"))).toBe(
      false,
    );
  },
  TIMEOUT_MS,
);

test.skipIf(!supportsCursor)(
  "the packed adapter distinguishes the two arms",
  () => {
    const { project, run, bin } = cloneInstalled();
    installCursorPeer(project, "1.6.0");
    expectCursorAcceptance(packageDir, project, (...args) => run(bin, ...args));
    expect(
      fs.existsSync(path.join(project, "node_modules/@cursor/sdk/index.mjs")),
    ).toBe(true);
  },
  TIMEOUT_MS,
);
