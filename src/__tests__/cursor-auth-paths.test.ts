import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, expect, onTestFinished, test, vi } from "vitest";
import { stageRun } from "../archive.js";
import { EXIT } from "../exit-codes.js";
import {
  cursorServers,
  hasCursorMcpSettings,
} from "../harnesses/cursor/mcp.js";
import { snapshot } from "../snapshot.js";
import { buildCursorWorker, CASE, cursorRig } from "../testing/cursor-turns.js";
import { supportsCursor } from "../testing/packed-cursor.js";
import { readResults } from "../testing/sandbox.js";

const CURSOR_AUTH = ".cursor/auth.json";
const LEGACY_LOGINS = [
  CURSOR_AUTH,
  ".config/cursor/auth.json",
  ".cursor/sdk/auth.json",
];
const DUMMY_LOGIN = "dummy-operator-login-for-archive-exclusion";
const TIMEOUT = 30_000;

let buildDir: string;

beforeAll(() => {
  const build = buildCursorWorker();
  buildDir = build.dir;
  return build.dispose;
}, TIMEOUT);

/**
 * Plants fake operator logins and a prompt that checks for copies before creating its own.
 * @param kit - The isolated runner.
 * @param checks - The checks to score after the prompt.
 */
function plantLegacyLogins(
  kit: ReturnType<typeof cursorRig>,
  checks: Record<string, unknown>[],
): void {
  for (const login of LEGACY_LOGINS) kit.box.write(login, DUMMY_LOGIN);
  kit.box.write(`${CASE}/prompt.md`, "legacy auth paths");
  kit.box.write(`${CASE}/case.json`, { checks });
}

test.skipIf(!supportsCursor)(
  "Cursor copies no login files and removes legacy login paths before a command check",
  async () => {
    const kit = cursorRig(buildDir);
    plantLegacyLogins(kit, [
      { type: "output_contains", text: "[false,false,false]" },
      ...LEGACY_LOGINS.map((login) => ({
        type: "file_exists",
        path: login,
        root: "home",
      })),
      {
        type: "command",
        run: LEGACY_LOGINS.map((login) => `test ! -e "$HOME/${login}"`).join(
          " && ",
        ),
      },
    ]);
    const ran = await kit.score();
    expect(ran.status, ran.stderr).toBe(EXIT.ok);
    const [record] = readResults(kit.out).records;
    expect(record?.checks.map(({ score }) => score)).toEqual([1, 1, 1, 1, 1]);
  },
  TIMEOUT,
);

test.skipIf(!supportsCursor)(
  "a kept Cursor archive excludes the legacy login paths and matching content",
  async () => {
    const kit = cursorRig(buildDir);
    plantLegacyLogins(kit, [
      { type: "output_contains", text: "[false,false,false]" },
    ]);
    for (const login of LEGACY_LOGINS)
      kit.box.write(`${CASE}/workspace/${login}`, "{}");
    kit.box.write(`${CASE}/workspace/notes.txt`, "kept");
    kit.box.write(`${CASE}/workspace/renamed.json`, DUMMY_LOGIN);
    const ran = await kit.score("--keep-workspaces");
    expect(ran.status, ran.stderr).toBe(EXIT.ok);
    const [record] = readResults(kit.out).records;
    const archive = record?.workspaceArchive;
    expect(archive?.omitted).toEqual([
      "workspace/renamed.json",
      "seed/renamed.json",
    ]);
    const names = execFileSync(
      "tar",
      ["-tf", path.join(kit.out, archive?.path ?? "")],
      { encoding: "utf8" },
    )
      .trim()
      .split("\n");
    expect(names).toContain("workspace/notes.txt");
    expect(names).toContain("seed/notes.txt");
    for (const root of ["workspace", "seed", "home"]) {
      for (const login of LEGACY_LOGINS)
        expect(names).not.toContain(`${root}/${login}`);
      expect(names).not.toContain(`${root}/renamed.json`);
    }
  },
  TIMEOUT,
);

test("direct stageRun excludes protectedPaths from home, homeSeed, and loginHashes even when authFiles is empty", () => {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "stage-protected-")),
  );
  const operatorHome = path.join(root, "operator-home");
  fs.mkdirSync(operatorHome, { recursive: true });
  vi.stubEnv("HOME", operatorHome);
  onTestFinished(() => {
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const workspace = path.join(root, "workspace");
  const home = path.join(root, "home");
  fs.mkdirSync(path.join(workspace, ".cursor"), { recursive: true });
  fs.mkdirSync(path.join(workspace, ".pi/agent"), { recursive: true });
  fs.mkdirSync(path.join(home, ".cursor"), { recursive: true });
  fs.writeFileSync(path.join(home, CURSOR_AUTH), DUMMY_LOGIN);
  fs.writeFileSync(path.join(workspace, CURSOR_AUTH), "{}");
  fs.writeFileSync(path.join(workspace, ".pi/agent/models.json"), "{}");
  fs.writeFileSync(path.join(workspace, "copy.json"), DUMMY_LOGIN);
  fs.writeFileSync(path.join(workspace, "kept.txt"), "ok");
  const homeSeed = snapshot(home);
  homeSeed.set(CURSOR_AUTH, "distinct-seed-hash-for-path-only-check");
  const staged = stageRun({
    workspace,
    home,
    seedDir: null,
    remoteDir: null,
    homeSeed,
    authFiles: [".pi/agent/models.json"],
    protectedAuthPaths: [CURSOR_AUTH],
  });
  onTestFinished(() => {
    staged.dispose();
  });
  expect(staged.omitted).toEqual(["workspace/copy.json"]);
  expect(fs.existsSync(path.join(staged.dir, "home", CURSOR_AUTH))).toBe(false);
  expect(fs.existsSync(path.join(staged.dir, "workspace", CURSOR_AUTH))).toBe(
    false,
  );
  expect(fs.existsSync(path.join(staged.dir, "workspace/copy.json"))).toBe(
    false,
  );
  expect(fs.existsSync(path.join(staged.dir, "workspace/kept.txt"))).toBe(true);
  expect(
    fs.existsSync(path.join(staged.dir, "workspace/.pi/agent/models.json")),
  ).toBe(true);
  const seed = JSON.parse(
    fs.readFileSync(path.join(staged.dir, "home-seed.json"), "utf8"),
  ) as Record<string, string>;
  expect(seed).not.toHaveProperty(CURSOR_AUTH);
});

test("hasCursorMcpSettings fails closed on non-ENOENT filesystem errors", () => {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "mcp-obstructed-")),
  );
  const fakeHome = path.join(root, "home");
  const cwd = path.join(root, "cwd");
  fs.mkdirSync(fakeHome, { recursive: true });
  fs.mkdirSync(cwd, { recursive: true });
  fs.writeFileSync(path.join(cwd, ".cursor"), "not a directory");
  vi.stubEnv("HOME", fakeHome);
  vi.stubEnv("CURSOR_CONFIG_DIR", path.join(fakeHome, ".cursor"));
  const cwdSpy = vi.spyOn(process, "cwd").mockReturnValue(cwd);
  onTestFinished(() => {
    cwdSpy.mockRestore();
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  });
  expect(() => hasCursorMcpSettings()).toThrow(/ENOTDIR/);
});

test("cursorServers rejects malformed staged server configs before launching the SDK", () => {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "bad-mcp-config-")),
  );
  onTestFinished(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });
  for (const payload of [
    "{}",
    JSON.stringify({ mcpServers: { bad: { command: 1, args: [], env: {} } } }),
    JSON.stringify({
      mcpServers: {
        bad: { command: "node", args: [1], env: { CALLS_LOG: "x" } },
      },
    }),
  ]) {
    fs.writeFileSync(path.join(root, "servers.json"), payload);
    expect(() => cursorServers(root, 0)).toThrow(/invalid staged Cursor MCP/);
  }
});
