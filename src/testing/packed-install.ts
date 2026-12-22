import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect } from "vitest";
import { parseCursor } from "../harnesses/cursor/stream.js";
import { supportsCursor } from "./packed-cursor.js";
import { fixture } from "./sandbox.js";

export const DUMMY_KEY = "fixture-key";

/**
 * Places the offline stand-in directory where Node can resolve it as an ESM peer.
 * @param dir - The install root or case workspace.
 * @param version - The version advertised by the fixture manifest.
 */
export function installCursorPeer(dir: string, version: string): void {
  const peer = path.join(dir, "node_modules/@cursor/sdk");
  fs.rmSync(peer, { recursive: true, force: true });
  fs.cpSync(fixture("cursor-sdk"), peer, { recursive: true });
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
export function expectCursorWorker(project: string, cwd: string): void {
  const worker = path.join(
    project,
    "node_modules/skill-evals/dist/harnesses/cursor/worker.js",
  );
  const request = {
    v: 1,
    mode: "prompt",
    model: "fixture-model",
    prompt: "loud",
    turnIndex: 0,
    maxSteps: null,
    mcpDir: null,
    sessionId: null,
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
    { cwd, encoding: "utf8", input: JSON.stringify(request), env },
  );
  expect(imported.status, imported.stderr).toBe(0);
  expect(imported.stdout).toBe("imported");
}
