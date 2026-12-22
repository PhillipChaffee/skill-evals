import type { SpawnSyncReturns } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { expect } from "vitest";
import { EXIT } from "../exit-codes.js";
import { requireSandbox } from "../os-sandbox.js";
import { gitRepo, readResults, writeRaw } from "./sandbox.js";

type Run = (command: string, ...args: string[]) => SpawnSyncReturns<string>;
type Cli = (...args: string[]) => SpawnSyncReturns<string>;
type Install = { project: string; run: Run; bin: string };
const HARNESS = ["--harness", "cursor"];
const MODEL = ["--model", "gemini-4-neon"];
const SINGLE = ["--reps", "1", "--yes"];
const CASE_ID = "greet/trigger";
const SKILL = ".cursor/skills/greet";
const COMMITTED = "committed hello";
const EDITED = "working-tree hello";
const SDK_NODE_MAJOR = 22;
const SDK_NODE_MINOR = 13;
const EXECUTABLE = 0o755;

export const supportsCursor = (() => {
  const [major = 0, minor = 0] = process.versions.node.split(".").map(Number);
  return (
    major > SDK_NODE_MAJOR ||
    (major === SDK_NODE_MAJOR && minor >= SDK_NODE_MINOR)
  );
})();

/**
 * Parses the first check row from the installed command.
 * @param cli - The installed CLI.
 * @returns The first row, distinct from the command's exit status.
 */
const probe = (cli: Cli): unknown => {
  const check = cli(
    "check",
    ...HARNESS,
    "--subject",
    "none",
    ...MODEL,
    "--json",
  );
  expect(check.status, check.stderr).toBe(0);
  return (JSON.parse(check.stdout) as unknown[])[0];
};

/**
 * Plants a discoverable Cursor skill and cases in the source installation.
 * @param project - The packed tarball's install directory.
 */
function plant(project: string): void {
  const box = { root: project };
  const skillFile = writeRaw(box, `${SKILL}/SKILL.md`, COMMITTED);
  writeRaw(box, `${SKILL}/evals/trigger/prompt.md`, "inspect the treatment");
  const cases = `${SKILL}/evals`;
  writeRaw(
    box,
    `${cases}/trigger/case.json`,
    JSON.stringify({
      model: "case-model",
      checks: [{ type: "output_contains", text: "placedNames" }],
    }),
  );
  writeRaw(box, `${cases}/skipped/prompt.md`, "should not run");
  writeRaw(
    box,
    `${cases}/skipped/case.json`,
    JSON.stringify({
      requires: ["bin:fixture-command-that-does-not-exist"],
      checks: [{ type: "output_contains", text: "should not run" }],
    }),
  );
  const git = gitRepo(project);
  git("add", SKILL);
  git("commit", "-qm", "add greet and its cases");
  fs.writeFileSync(skillFile, EDITED);
}

/**
 * Verifies effective inputs in three actual packed worker runs.
 * @param project - The packed tarball's install directory.
 * @param cli - The installed CLI with an offline peer.
 */
function expectSubjects(project: string, cli: Cli): void {
  plant(project);
  const flags = [...HARNESS, ...SINGLE, "--cases", `${SKILL}/evals`];
  const orphan = "orphan/evals";
  writeRaw(
    { root: project },
    `${orphan}/trigger/prompt.md`,
    "not owned by a skill",
  );
  const invalid = cli(
    "score",
    "--subject",
    "none",
    ...HARNESS,
    ...MODEL,
    ...SINGLE,
    "--cases",
    orphan,
  );
  expect(invalid.status).toBe(EXIT.usage);
  expect(invalid.stderr).toMatch(/SKILL\.md/);
  const seen = ["none", ".", "HEAD"].map((subject, index) => {
    const out = path.resolve(project, `../cursor-subject-${String(index)}`);
    const model = subject === "none" ? [] : ["--model", "fallback-model"];
    const scored = cli(
      "score",
      "--subject",
      subject,
      "--out",
      out,
      ...flags,
      ...model,
    );
    expect(scored.status, scored.stderr).toBe(0);
    const { meta, records } = readResults(out);
    expect(meta.harnessVersions).toMatchObject({ cursor: "1.6.0" });
    expect(records.map(({ caseId }) => caseId)).toEqual([CASE_ID]);
    return JSON.parse(records[0]?.finalText ?? "") as {
      model: string;
      placedNames: string[];
      installedEvals: boolean;
      skill: string | null;
    };
  });
  const [none, directory, ref] = seen;
  const placedNames = [none?.placedNames, directory?.placedNames];
  expect(placedNames).toEqual([[], ["greet"]]);
  expect(ref?.placedNames).toEqual(["greet"]);
  for (const { installedEvals, model } of seen) {
    expect(installedEvals).toBe(false);
    expect(model).toBe("case-model");
  }
  expect(seen.map((item) => item.skill)).toEqual([null, EDITED, COMMITTED]);
}

/**
 * Starts the packed CLI with a Node launcher that refuses to run if the project leaks.
 * @param kit - The packed tarball's installation details.
 * @returns The CLI with the project-local override.
 */
function localNodeCli(kit: Install): Cli {
  const { project, run, bin } = kit;
  const launcher = writeRaw(
    { root: project },
    "local-node",
    `#!/bin/sh
if test -e ${JSON.stringify(path.join(project, "package.json"))}; then
  echo "Cursor launcher saw the masked project" >&2
  exit 1
fi
exec ${JSON.stringify(process.execPath)} "$@"
`,
  );
  fs.chmodSync(launcher, EXECUTABLE);
  return (...args) =>
    run("/usr/bin/env", `SKILL_EVALS_BIN_CURSOR=${launcher}`, bin, ...args);
}

/**
 * Checks that planning never imports the peer and that Linux masks fail closed.
 * @param kit - The packed tarball's installation details.
 * @param cli - The installed CLI with an offline peer.
 */
function expectConfinement(kit: Install, cli: Cli): void {
  const { project, bin } = kit;
  const peer = path.join(project, "node_modules/@cursor/sdk");
  const started = path.join(peer, "started");
  fs.appendFileSync(
    path.join(peer, "index.mjs"),
    '\nimport { appendFileSync as mark } from "node:fs";\nmark(new URL("./started", import.meta.url), "started\\n");\n',
  );
  const flags = ["--subject", "none", ...HARNESS, ...MODEL, "--case", CASE_ID];
  const plan = cli("plan", ...flags, "--reps", "1");
  expect(plan.status, plan.stderr).toBe(0);
  expect(fs.existsSync(started), "planning must not import the peer").toBe(
    false,
  );
  if (process.platform !== "linux") return;
  try {
    requireSandbox({ PATH: process.env["PATH"] });
  } catch {
    return;
  }
  const score = (out: string, run: Cli, ...more: string[]) =>
    run(
      "score",
      ...flags,
      ...SINGLE,
      "--out",
      path.resolve(project, `../${out}`),
      ...more,
    );
  const open = score("open", cli);
  expect(open.status, open.stderr).toBe(0);
  expect(fs.readFileSync(started, "utf8")).toBe("started\n");

  const hidden = score("hidden-worker", localNodeCli(kit), "--sandbox");
  expect(hidden.status, hidden.stderr).toBe(EXIT.invalid);
  expect(hidden.stderr).toMatch(
    /Cursor SDK worker installation.*--sandbox.*@cursor\/sdk/,
  );
  expect(fs.readFileSync(started, "utf8")).toBe("started\n");

  // Expose only the compiled runner: the SDK and the project must still be hidden.
  const dist = path.dirname(fs.realpathSync.native(bin));
  writeRaw(
    { root: project },
    "skill-evals.config.json",
    JSON.stringify({ sandboxExpose: [dist] }),
  );
  const peerHidden = score("hidden-peer", cli, "--sandbox");
  expect(peerHidden.status, peerHidden.stderr).toBe(EXIT.invalid);
  expect(peerHidden.stderr).toMatch(
    /Cursor SDK unavailable.*@cursor\/sdk@1\.6\.0.*Node >=22\.13/,
  );
  expect(fs.readFileSync(started, "utf8")).toBe("started\n");
}

/**
 * Runs packed Cursor end to end using an optional local stand-in for the SDK.
 * @param kit - The packed tarball's installation details.
 * @param kit.project - The installed project's directory.
 * @param kit.run - The launcher with an isolated environment.
 * @param kit.bin - The packed skill-evals executable.
 * @param installPeer - Exercises the packed worker and leaves a valid peer beside the runner.
 */
export function expectPackedCursor(
  kit: Install,
  installPeer: () => void,
): void {
  const { project, run, bin } = kit;
  const cli: Cli = (...args) => run(bin, ...args);
  const absent = probe(cli);
  expect(absent).toMatchObject({ installed: false, ran: null });
  installPeer();
  const present = probe(cli);
  expect(present).toMatchObject(
    supportsCursor
      ? {
          installed: true,
          ran: true,
          error: null,
          skills: null,
          adapterStatus: "real-model",
        }
      : { installed: false, ran: null },
  );
  const preload = writeRaw(
    { root: project },
    "node-22-12.mjs",
    'Object.defineProperty(process.versions, "node", { value: "22.12.0" });\n',
  );
  const older = probe((...args) =>
    run(
      process.execPath,
      "--import",
      preload,
      fs.realpathSync.native(bin),
      ...args,
    ),
  );
  expect(older).toMatchObject({ installed: false, ran: null });
  if (supportsCursor) {
    expectSubjects(project, cli);
    expectConfinement(kit, cli);
  }
}
