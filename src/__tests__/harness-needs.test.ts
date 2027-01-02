import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { EXIT } from "../exit-codes.js";
import * as runtime from "../harnesses/cursor/runtime.js";
import { ranBy } from "../testing/harness-run.js";
import { plantCase, plugin } from "../testing/plant.js";
import type { Sandbox } from "../testing/sandbox.js";
import { readResults, sandbox } from "../testing/sandbox.js";

const EXECUTABLE = 0o755;
const CHECKS = [{ type: "output_contains", text: "hi" }];
const event = (type: string, part: Record<string, unknown>): string =>
  `echo '${JSON.stringify({ type, sessionID: "s", part })}'`;
const USED = {
  cost: 0.5,
  tokens: { input: 1, output: 1, cache: { read: 0, write: 0 } },
};

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * Writes a stand-in for the OpenCode CLI that notes each start, answers "hi" and ends well.
 * @param box - Where to write it.
 * @param before - Shell commands that it runs before it answers.
 * @returns The variables that make a command use it, and the file that holds its starts.
 */
function openCode(box: Sandbox, before = ":") {
  const starts = path.join(box.root, "opencode-starts");
  const bin = box.write(
    "opencode",
    [
      "#!/bin/bash",
      '[ "$1" = run ] || { echo 1.19.6; exit; }',
      `echo run >> '${starts}'`,
      before,
      event("step_start", {}),
      event("text", { text: "hi" }),
      event("step_finish", USED),
    ].join("\n"),
  );
  fs.chmodSync(bin, EXECUTABLE);
  return { starts, env: { SKILL_EVALS_BIN_OPENCODE: bin } };
}

/**
 * Scores one case in OpenCode's stand-in.
 * @param box - The sandbox.
 * @param env - The variables that name the stand-in.
 * @param flags - More of the command line.
 * @returns What the command did.
 */
const scoreIn = (
  box: Sandbox,
  env: Record<string, string>,
  ...flags: string[]
) =>
  box.cli(
    [
      ...["score", "--cases", plantCase(box, CHECKS), "--reps", "1"],
      ...["--harness", "opencode", "--out", path.join(box.root, "out")],
      ...flags,
    ],
    env,
  );

test("a plugin that OpenCode loads nothing of stops the command, which names the way to test its skills", async () => {
  const box = sandbox();
  const { starts, env } = openCode(box);
  const ran = await scoreIn(box, env, "--subject", plugin(box, "kit", {}));
  expect(ran.status).toBe(EXIT.usage);
  expect(ran.stderr).toContain("opencode cannot load the subject as a plugin");
  expect(ran.stderr).toContain("--subject ./skills");
  expect(fs.existsSync(starts)).toBe(false);
});

test.each([
  ["package.json", { name: "kit", main: "./plugin.js" }],
  ["index.js", "export const Kit = async () => ({});\n"],
])("a plugin with an entry for OpenCode, %s, runs", async (file, content) => {
  const box = sandbox();
  const { starts, env } = openCode(box);
  const kit = plugin(box, "kit", {});
  box.write(`kit/${file}`, content);
  const ran = await scoreIn(box, env, "--subject", kit);
  expect(ran.status, ran.stderr).toBe(EXIT.ok);
  expect(fs.existsSync(starts)).toBe(true);
});

test("an archive of an OpenCode run leaves out the packages it fetched, and keeps its sessions and the workspace", async () => {
  const box = sandbox();
  const kept = ["home/.local/share/opencode/db", "workspace/node_modules/own"];
  const fetched = [
    ".npm/_cacache",
    ".config/opencode/node_modules",
    ".cache/opencode/node_modules",
  ];
  const { env } = openCode(
    box,
    [
      "PATH=/usr/bin:/bin",
      ...fetched.map((dir) => `mkdir -p "$HOME/${dir}"; : > "$HOME/${dir}/p"`),
      'mkdir -p "$HOME/.local/share/opencode" node_modules',
      'echo x > "$HOME/.local/share/opencode/db"; echo x > node_modules/own',
    ].join("\n"),
  );
  const flags = ["--subject", "none", "--keep-workspaces"];
  const ran = await scoreIn(box, env, ...flags);
  expect(ran.status, ran.stderr).toBe(EXIT.ok);
  const out = path.join(box.root, "out");
  const [record] = readResults(out).records;
  const archive = path.join(out, record?.workspaceArchive?.path ?? "");
  const names = execFileSync("tar", ["-tf", archive], { encoding: "utf8" });
  for (const name of kept) expect(names).toContain(name);
  for (const dir of fetched) expect(names).not.toContain(`${dir}/`);
});

test("a case can bring its own OpenCode configuration in its home", async () => {
  const box = sandbox();
  const own = ".config/opencode/opencode.json";
  const { env } = openCode(
    box,
    `[ "$(< "$HOME/${own}")" = mine ] || { echo "no file of the case" >&2; exit 1; }`,
  );
  const cases = plantCase(box, CHECKS, { home: "home" });
  box.write(`cases/evals/restate/home/${own}`, "mine");
  const ran = await box.cli(
    [
      ...["score", "--subject", "none", "--cases", cases, "--reps", "1"],
      ...["--harness", "opencode"],
    ],
    env,
  );
  expect(ran.status, ran.stderr).toBe(EXIT.ok);
});

test.each([["--dry-run", EXIT.ok] as const, ["--yes", EXIT.usage] as const])(
  "Cursor without its key: %s ends with exit code %i",
  async (flag, status) => {
    const box = sandbox();
    vi.spyOn(runtime, "cursorRuntime").mockReturnValue({
      url: "file:///unused",
      version: "1.6.0",
    });
    vi.stubEnv("CURSOR_API_KEY", " ");
    const ran = await box.cli(
      [
        ...["score", "--subject", "none", "--cases", plantCase(box, CHECKS)],
        ...["--harness", "cursor", "--model", "m", flag],
      ],
      { SKILL_EVALS_BIN_CURSOR: box.pi },
    );
    vi.unstubAllEnvs();
    expect(ran.status, ran.stderr).toBe(status);
    expect(ran.stderr.includes("cursor needs CURSOR_API_KEY")).toBe(
      status === EXIT.usage,
    );
    expect(fs.existsSync(box.started)).toBe(false);
  },
);

/**
 * Reads the command line that an adapter starts its harness with, and the OpenCode config in the run's home.
 * @param id - The adapter.
 * @param noTools - Whether the harness is started as a judge.
 * @returns Both, as one text.
 */
const startOf = async (id: string, noTools: boolean): Promise<string> => {
  const show = 'cat "$HOME/.config/opencode/config.json" 2>/dev/null';
  const script = `{ echo "$*"; ${show}; } >&2; exit 1`;
  return (await ranBy(id, script, { noTools })).error ?? "";
};

test.each([
  ["pi", "--no-tools"],
  ["opencode", '"permission":"deny"'],
])(
  "%s starts with no tools as the judge, and keeps them in a run",
  async (id, off) => {
    const shown = async (judge: boolean) =>
      (await startOf(id, judge)).replaceAll(/\s/g, "");
    expect(await shown(true)).toContain(off);
    expect(await shown(false)).not.toContain(off);
  },
);

test("Codex is asked to show the model what each skill is for", async () => {
  expect(await startOf("codex", false)).toContain(
    "-c features.omit_skill_descriptions=false",
  );
});
