import { execFileSync } from "node:child_process";
import path from "node:path";
import { beforeAll, expect, test } from "vitest";
import { EXIT } from "../exit-codes.js";
import { buildCursorWorker, CASE, cursorRig } from "../testing/cursor-turns.js";
import { supportsCursor } from "../testing/packed-cursor.js";
import { readResults } from "../testing/sandbox.js";

const LEGACY_LOGINS = [".cursor/auth.json", ".config/cursor/auth.json"];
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
      { type: "output_contains", text: "[false,false]" },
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
    expect(record?.checks.map(({ score }) => score)).toEqual([1, 1, 1, 1]);
  },
  TIMEOUT,
);

test.skipIf(!supportsCursor)(
  "a kept Cursor archive excludes the legacy login paths and matching content",
  async () => {
    const kit = cursorRig(buildDir);
    plantLegacyLogins(kit, [
      { type: "output_contains", text: "[false,false]" },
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
