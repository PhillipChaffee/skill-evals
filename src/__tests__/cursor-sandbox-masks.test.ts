import fs from "node:fs";
import path from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import * as runtime from "../harnesses/cursor-runtime.js";
import { maskingOf } from "../sandbox-masks.js";
import { sandbox } from "../testing/sandbox.js";
import { SUMMARY, startsOf } from "../testing/suite.js";

const EXECUTABLE = 0o755;

/**
 * Builds a minimal isolated machine outside `/tmp` for Cursor sandbox masking checks.
 * @returns The root path helper and throwaway home directory.
 */
function cursorMachine() {
  const root = fs.realpathSync.native(fs.mkdtempSync("/var/tmp/cursor-masks-"));
  onTestFinished(() => {
    fs.rmSync(root, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });
  const at = (...parts: string[]): string => path.join(root, ...parts);
  const home = at("home");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(at("proj/out"), { recursive: true });
  vi.stubEnv("HOME", home);
  return { at, home };
}

test.skipIf(process.platform !== "linux")(
  "a project-local Cursor launcher does not expose the project or relaunch unconfined",
  async () => {
    const box = sandbox();
    const peer = vi.spyOn(runtime, "cursorRuntime").mockReturnValue({
      url: "file:///unused/sdk/index.mjs",
      version: "1.6.0",
    });
    onTestFinished(() => {
      peer.mockRestore();
    });
    box.write("greet/evals/trigger/prompt.md", "say hello");
    box.write("greet/evals/trigger/case.json", { checks: [SUMMARY] });
    const launcher = box.write(
      "node-stand-in",
      `#!/usr/bin/env node
import fs from "node:fs";
fs.appendFileSync(${JSON.stringify(box.started)}, "unconfined\\n");
`,
    );
    const wrapped = path.join(path.dirname(box.started), "wrapped.log");
    const bwrap = path.join(path.dirname(box.started), "bwrap");
    fs.chmodSync(launcher, EXECUTABLE);
    fs.writeFileSync(
      bwrap,
      `#!/usr/bin/env node
import fs from "node:fs";
const at = process.argv.indexOf("--");
if (at < 0) process.exit(0);
const worker = process.argv[at + 2];
fs.appendFileSync(${JSON.stringify(wrapped)}, JSON.stringify(process.argv.slice(2, at)) + "\\n");
console.error("Error: Cannot find module '" + worker + "'");
process.exitCode = 1;
`,
      { mode: EXECUTABLE },
    );
    const flags = ["--model", "m", "--reps", "1", "--sandbox"];
    const result = await box.cli(
      ["score", "--subject", "none", "--harness", "cursor", ...flags],
      { CURSOR_API_KEY: "fixture-key", SKILL_EVALS_BIN_CURSOR: launcher },
    );
    expect(result.status).toBe(3);
    expect(result.stderr).toMatch(
      /Cursor SDK worker installation.*--sandbox.*@cursor\/sdk/,
    );
    const args = JSON.parse(fs.readFileSync(wrapped, "utf8")) as string[];
    expect(args).toContain("--tmpfs");
    const bound = args.filter((_, index) => args[index - 1] === "--ro-bind");
    expect(bound).not.toContain(box.root);
    expect(bound).toContain(launcher);
    expect(startsOf(box)).toBe(0);
  },
);

test.each(["proj", "home/kit/evals", "home/kit", "proj/..evals"])(
  "Cursor binds only the launcher instead of exposing %s",
  (layout) => {
    const box = cursorMachine();
    const launcherDir = box.at(layout);
    const cases = box.at("home/kit/evals");
    const dottedCases = box.at("proj/..evals");
    const linkedCases = box.at("linked-evals");
    const binDir = path.join(launcherDir, "bin");
    const launcher = path.join(launcherDir, "launcher");
    const bin = box.at("node-link");
    fs.mkdirSync(cases, { recursive: true });
    fs.mkdirSync(dottedCases, { recursive: true });
    fs.mkdirSync(binDir, { recursive: true });
    fs.writeFileSync(launcher, "", { mode: EXECUTABLE });
    fs.writeFileSync(path.join(binDir, "node"), "", { mode: EXECUTABLE });
    fs.symlinkSync(cases, linkedCases);
    fs.symlinkSync(launcher, bin);
    vi.stubEnv("PATH", `${binDir}:/usr/bin`);
    const where = {
      outDir: box.at("proj/out"),
      projectRoot: box.at("proj"),
      casesDirs: [linkedCases, dottedCases],
      bin,
    };
    expect(maskingOf(where).exposed).toContain(launcherDir);
    const { exposed, masked } = maskingOf({ ...where, keepInputsMasked: true });
    expect(masked).toContain(box.home);
    expect(exposed).not.toContain(launcherDir);
    expect(exposed).toContain(launcher);
  },
);
