import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect, onTestFinished, test } from "vitest";
import { parseCursor } from "../harnesses/cursor/stream.js";
import {
  expectPackedCursor,
  supportsCursor,
} from "../testing/packed-cursor.js";
import { expectCursorAcceptance } from "../testing/packed-cursor-acceptance.js";
import { expectPackedJudge } from "../testing/packed-cursor-judge.js";
import { expectPackedMcp } from "../testing/packed-cursor-mcp.js";
import { fakeHarness, fixture } from "../testing/sandbox.js";

const packageDir = path.resolve(import.meta.dirname, "../..");
// Packing compiles the sources first, and installing unpacks the result.
const TIMEOUT_MS = 120_000;
const DUMMY_KEY = "fixture-key";

const npm = (cwd: string, ...args: string[]): string =>
  execFileSync("npm", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });

/**
 * Packs this package and installs the tarball into a new, empty project.
 * @returns The project directory, the files the tarball holds, and a `run` that starts a command there the way a
 *   user's shell would, with the fake harness standing in for Claude Code.
 */
function installed() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pack-")));
  onTestFinished(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });
  const project = path.join(root, "project");
  fs.mkdirSync(project);
  const packed = npm(packageDir, "pack", "--json", "--pack-destination", root);
  // Skips what the build that packing runs may print before the JSON.
  const listing = packed.slice(packed.search(/^\[$/m));
  const [tarball] = JSON.parse(listing) as [
    { filename: string; files: { path: string }[] },
  ];
  npm(project, "init", "-y");
  const flags = ["--no-audit", "--no-fund", "--offline"];
  npm(project, "install", ...flags, path.join(root, tarball.filename));
  const files = tarball.files.map((file) => file.path);
  expect(files).toContain("dist/harnesses/cursor/worker.js");
  expect(files.some((file) => file.includes("node_modules/@cursor"))).toBe(
    false,
  );
  expect(fs.existsSync(path.join(project, "node_modules/@cursor"))).toBe(false);
  const env = {
    PATH: process.env["PATH"],
    HOME: root,
    CURSOR_API_KEY: DUMMY_KEY,
    SKILL_EVALS_BIN_CLAUDE_CODE: fakeHarness,
    SKILL_EVALS_STATE_DIR: path.join(root, "state"),
  };
  const run = (command: string, ...args: string[]) =>
    spawnSync(command, args, {
      cwd: project,
      encoding: "utf8",
      env,
    });
  return { project, files, run };
}

/**
 * Places the offline stand-in where Node can resolve it as an ESM peer.
 * @param dir - The install root or case workspace.
 * @param version - The version advertised by the fixture manifest.
 */
function installCursorPeer(dir: string, version: string): void {
  const peer = path.join(dir, "node_modules/@cursor/sdk");
  fs.mkdirSync(peer, { recursive: true });
  fs.copyFileSync(fixture("cursor-sdk.mjs"), path.join(peer, "index.mjs"));
  fs.writeFileSync(
    path.join(peer, "package.json"),
    JSON.stringify({
      name: "@cursor/sdk",
      version,
      type: "module",
      engines: { node: ">=22.13" },
      exports: { ".": { import: "./index.mjs", require: "./missing.cjs" } },
    }),
  );
}

/**
 * Isolates every settings root and supplies only a dummy credential to a packed worker.
 * @param project - The installed project's directory inside a test-owned root.
 * @returns A reusable, neutral environment for direct worker launches.
 */
function workerEnv(project: string) {
  const settings = path.join(path.dirname(project), "settings");
  fs.mkdirSync(settings);
  return {
    PATH: process.env["PATH"],
    HOME: settings,
    USERPROFILE: settings,
    CURSOR_CONFIG_DIR: path.join(settings, "cursor"),
    CURSOR_API_KEY: DUMMY_KEY,
    TMPDIR: settings,
  };
}

/**
 * Exercises peer resolution and the private entry from a case workspace.
 * @param project - The project the tarball was installed into.
 * @param cwd - The case directory; an SDK planted here must not be used.
 */
function expectCursorWorker(project: string, cwd: string): void {
  const worker = path.join(
    project,
    "node_modules/skill-evals/dist/harnesses/cursor/worker.js",
  );
  const request = {
    v: 1,
    model: "fixture-model",
    prompt: "loud",
    turnIndex: 0,
    maxSteps: null,
    mcpDir: null,
    sessionId: null,
    compact: false,
    noTools: false,
    projectRules: false,
  };
  const env = workerEnv(project);
  const run = (input = JSON.stringify(request)) => {
    const result = spawnSync(process.execPath, [worker], {
      input,
      cwd,
      env,
      encoding: "utf8",
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).not.toContain(DUMMY_KEY);
    expect(result.stdout.match(/"type":"end"/g)).toHaveLength(1);
    return parseCursor(result.stdout);
  };
  expect(run().error).toMatch(/unavailable/i);
  installCursorPeer(cwd, "1.6.0");
  expect(run().error).toMatch(/unavailable/i);
  installCursorPeer(project, "1.5.0");
  expect(run().error).toMatch(/unavailable/i);
  installCursorPeer(project, "1.6.0");
  if (supportsCursor)
    expect(run()).toMatchObject({ finalText: "pong", error: null });
  else expect(run().error).toMatch(/unavailable/i);
  expect(run(JSON.stringify(null)).error).toMatch(/invalid.*request/i);
  expect(run(`not JSON ${DUMMY_KEY}`).error).toMatch(/invalid.*request/i);
  expect(
    run(`${JSON.stringify(request)}\n${JSON.stringify(request)}`).error,
  ).toMatch(/invalid.*request/i);

  const url = pathToFileURL(worker).href;
  const script = `process.argv[1] = "not-a-file"; await import(${JSON.stringify(url)}); process.stdout.write("imported");`;
  const imported = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", script],
    {
      cwd,
      encoding: "utf8",
      input: JSON.stringify(request),
      env,
    },
  );
  expect(imported.status, imported.stderr).toBe(0);
  expect(imported.stdout).toBe("imported");
}

/**
 * Runs the packaged mock server and checks two replies to the same call.
 * @param project - The project the tarball was installed into.
 */
function expectMockServer(project: string): void {
  const tool = path.join(project, "mock/tracker");
  fs.mkdirSync(tool, { recursive: true });
  fs.writeFileSync(
    path.join(tool, "get.json"),
    JSON.stringify({
      description: "d",
      inputSchema: {},
    }),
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
}

test(
  "the packed tarball holds compiled code only, and it lists, scores, and imports from another directory",
  () => {
    const { project, files, run } = installed();
    expect(files).toContain("dist/bin.js");
    expect(files).toContain("dist/index.d.ts");
    expect(files).toContain("dist/mcp/mock-server.js");
    expect(files).toContain("schema/case.schema.json");
    expect(files).toContain("schema/config.schema.json");
    // The examples ship, and some hold TypeScript files that are the material of a case, so `.ts` is unshipped
    // everywhere but under `examples/`: this change is deliberate.
    const unshipped =
      /^src\/|\.test\.|testing|^dist\/docs\/|^(?!examples\/).*\.ts$(?<!\.d\.ts)/;
    expect(files.filter((file) => unshipped.test(file))).toEqual([]);

    const bin = path.join(project, "node_modules/.bin/skill-evals");
    const list = run(bin, "list");
    expect(list.status, list.stderr).toBe(0);
    expect(list.stdout).toMatch(/pi.*claude-code.*cursor.*opencode.*codex/s);

    expectMockServer(project);

    const caseDir = path.join(project, "skills/say/evals/hello");
    fs.mkdirSync(caseDir, { recursive: true });
    fs.writeFileSync(path.join(project, "skills/say/SKILL.md"), "Say hello.");
    fs.writeFileSync(path.join(caseDir, "prompt.md"), "say hello\n");
    const checks = [{ type: "file_exists", path: "out/summary.txt" }];
    fs.writeFileSync(
      path.join(caseDir, "case.json"),
      JSON.stringify({ checks }),
    );
    const flags = [
      "--harness",
      "claude-code",
      "--reps",
      "1",
      "--out",
      "results",
      "--yes",
    ];
    const scored = run(bin, "score", "--subject", "none", ...flags);
    expect(scored.status, scored.stderr).toBe(0);
    expect(scored.stdout).toMatch(
      /^Suite score: 1\.00 \(1 of 1 cases, 1 of 1 runs\)$/m,
    );
    expect(fs.existsSync(path.join(project, "results/results.json"))).toBe(
      true,
    );

    const script =
      'process.argv[1] = "not-a-file"; import("skill-evals").then((api) => console.log(Object.keys(api).sort().join()))';
    const imported = run(process.execPath, "-e", script);
    expect(imported.status, imported.stderr).toBe(0);
    expect(imported.stdout.trim(), imported.stderr).toBe(
      "EXIT,HARNESSES,evaluate,exitCodeOf,loadCases",
    );
    expectPackedCursor({ project, run, bin }, () => {
      expectCursorWorker(project, caseDir);
      fs.rmSync(path.join(project, "skills/say"), { recursive: true });
    });
    if (supportsCursor) {
      expectPackedJudge(project, run);
      expectPackedMcp(project, run);
    }
  },
  TIMEOUT_MS,
);

test.skipIf(!supportsCursor)(
  "the packed adapter distinguishes the two arms",
  () => {
    const { project, run, files } = installed();
    expect(files).not.toContain("test/cursor/skill-evals.config.json");
    installCursorPeer(project, "1.6.0");
    const bin = path.join(project, "node_modules/.bin/skill-evals");
    expectCursorAcceptance(packageDir, project, (...args) => run(bin, ...args));
  },
  TIMEOUT_MS,
);

test("the tarball holds the examples, the schemas and the docs", () => {
  // `--ignore-scripts` skips the build that `prepack` runs: only the file list of the tarball is read.
  const listing = npm(
    packageDir,
    "pack",
    "--dry-run",
    "--json",
    "--ignore-scripts",
  );
  const [tarball] = JSON.parse(listing) as [{ files: { path: string }[] }];
  const files = tarball.files.map((file) => file.path);
  for (const wanted of [
    "examples/skills/demo/evals/hello/case.json",
    "examples/skills/greet/SKILL.md",
    "examples/skills/greet/evals/morning/case.json",
    "examples/skills/pipeline-status/evals/_shared/mcp/gitlab-user/get_pipeline.json",
    "examples/graders/text-metrics.mjs",
    "schema/case.schema.json",
    "docs/src/content/docs/reference/checks.md",
  ]) {
    expect(files).toContain(wanted);
  }
  // Nothing else ships: every path starts with an allowed prefix, or is one of the named root files.
  const allowed =
    /^(dist\/|examples\/|schema\/|docs\/src\/content\/docs\/|README\.md$|LICENSE$|CHANGELOG\.md$|package\.json$)/;
  expect(files.filter((file) => !allowed.test(file))).toEqual([]);
});
