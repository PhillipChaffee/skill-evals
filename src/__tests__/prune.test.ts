import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { startTimeOf } from "../lock.js";
import { sandbox } from "../testing/sandbox.js";

const DAY_MS = 86_400_000;
const USAGE_ERROR = 2;
const OLD_ONLY = ["prune", "--older-than", "7"];
const ONE_DELETED = "1 run directory deleted";
const NOTHING = "nothing to prune";

/**
 * Names a default run directory as the tool does: the time, then four random bytes in hex.
 * @param daysAgo - How long ago the run started.
 * @param hex - The random part.
 * @returns The directory name.
 */
const nameOf = (daysAgo: number, hex = "0a1b2c3d"): string =>
  `${new Date(Date.now() - daysAgo * DAY_MS)
    .toISOString()
    .replace(/[:.]/g, "-")}-${hex}`;

/**
 * Makes a project with a state directory, and a run directory in it for each name.
 * @param names - The directory names under `<state dir>/runs`.
 * @returns The sandbox, and the `runs` directory.
 */
function withRuns(names: string[]) {
  const box = sandbox();
  const runs = path.join(box.env["SKILL_EVALS_STATE_DIR"] ?? "", "runs");
  for (const name of names) {
    fs.mkdirSync(path.join(runs, name), { recursive: true });
    fs.writeFileSync(path.join(runs, name, "results.json"), "{}");
  }
  return { box, runs };
}

const left = (runs: string): string[] => fs.readdirSync(runs).sort();

test("prune with no flag deletes every run directory, one line each and a total", async () => {
  const names = [nameOf(0.1), nameOf(3, "ffeeddcc"), nameOf(40, "00112233")];
  const { box, runs } = withRuns(names);
  const ran = await box.cli(["prune"]);
  expect(ran.status, ran.stderr).toBe(0);
  for (const name of names) {
    expect(ran.stdout).toContain(`deleted ${path.join(runs, name)}\n`);
  }
  expect(ran.stdout.trimEnd().split("\n").at(-1)).toBe(
    "3 run directories deleted",
  );
  expect(left(runs)).toEqual([]);
});

test("prune --older-than keeps the newer directories", async () => {
  const old = nameOf(10);
  const fresh = nameOf(2, "ffeeddcc");
  const { box, runs } = withRuns([old, fresh]);
  const ran = await box.cli(OLD_ONLY);
  expect(ran.status, ran.stderr).toBe(0);
  expect(ran.stdout).toContain(`deleted ${path.join(runs, old)}\n`);
  expect(ran.stdout).toContain(ONE_DELETED);
  expect(left(runs)).toEqual([fresh]);
});

test("prune --older-than takes a fraction of a day", async () => {
  const { box, runs } = withRuns([nameOf(0.5), nameOf(0.01, "ffeeddcc")]);
  const ran = await box.cli(["prune", "--older-than", "0.25"]);
  expect(ran.status, ran.stderr).toBe(0);
  expect(left(runs)).toHaveLength(1);
});

test.each(["0", "-1", "1e999", "soon", "0x10"])(
  "prune --older-than %s is a usage error that deletes nothing",
  async (value) => {
    const { box, runs } = withRuns([nameOf(30)]);
    const ran = await box.cli(["prune", `--older-than=${value}`]);
    expect(ran.status).toBe(USAGE_ERROR);
    expect(ran.stderr).toMatch(/--older-than/);
    expect(left(runs)).toHaveLength(1);
  },
);

test("prune --dry-run lists what it would delete and deletes nothing", async () => {
  const old = nameOf(10);
  const fresh = nameOf(2, "ffeeddcc");
  const { box, runs } = withRuns([old, fresh]);
  const ran = await box.cli([...OLD_ONLY, "--dry-run"]);
  expect(ran.status, ran.stderr).toBe(0);
  expect(ran.stdout).toContain(`would delete ${path.join(runs, old)}\n`);
  expect(ran.stdout).not.toContain(fresh);
  expect(ran.stdout).toContain("1 run directory would be deleted");
  expect(left(runs)).toEqual([fresh, old].sort());
});

test("prune skips a directory whose lock a live process holds, and says so", async () => {
  const held = nameOf(30);
  const free = nameOf(30, "ffeeddcc");
  const { box, runs } = withRuns([held, free]);
  const child = spawn("sleep", ["60"], { stdio: "ignore" });
  onTestFinished(() => {
    child.kill("SIGKILL");
  });
  const pid = child.pid as number;
  fs.writeFileSync(
    path.join(runs, held, ".lock"),
    JSON.stringify({
      pid,
      hostname: os.hostname(),
      bootId: null,
      startTime: startTimeOf(pid),
    }),
  );
  const ran = await box.cli(["prune"]);
  expect(ran.status, ran.stderr).toBe(0);
  expect(ran.stderr).toContain(`skipped ${path.join(runs, held)}`);
  expect(ran.stderr).toContain(`process ${String(pid)}`);
  expect(ran.stdout).toContain(ONE_DELETED);
  expect(left(runs)).toEqual([held]);
});

test("prune deletes a directory whose lock is left over from a process that is gone", async () => {
  const name = nameOf(30);
  const { box, runs } = withRuns([name]);
  fs.writeFileSync(
    path.join(runs, name, ".lock"),
    JSON.stringify({ pid: 2 ** 22 - 1, hostname: os.hostname() }),
  );
  const ran = await box.cli(["prune"]);
  expect(ran.status, ran.stderr).toBe(0);
  expect(left(runs)).toEqual([]);
});

test("prune leaves a symbolic link and a name that is no run directory alone, with a note each", async () => {
  const { box, runs } = withRuns([nameOf(30)]);
  const outside = path.join(box.root, "precious");
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "keep.txt"), "keep");
  const link = nameOf(30, "ffeeddcc");
  fs.symlinkSync(outside, path.join(runs, link));
  fs.mkdirSync(path.join(runs, "my-results"));
  fs.mkdirSync(path.join(runs, "2026-01-01T00-00-00-000Z-nothex!!"));
  fs.writeFileSync(path.join(runs, nameOf(30, "11111111")), "a file");
  const ran = await box.cli(["prune"]);
  expect(ran.status, ran.stderr).toBe(0);
  expect(ran.stdout).toContain(ONE_DELETED);
  expect(ran.stderr).toContain(`skipped ${path.join(runs, link)}`);
  expect(ran.stderr).toContain("symbolic link");
  expect(ran.stderr).toContain(`skipped ${path.join(runs, "my-results")}`);
  expect(ran.stderr).toContain("not the name of a run directory");
  expect(ran.stderr).toContain("not a directory");
  expect(fs.readFileSync(path.join(outside, "keep.txt"), "utf8")).toBe("keep");
  expect(left(runs)).toHaveLength(4);
});

test("prune never follows a link inside a run directory", async () => {
  const name = nameOf(30);
  const { box, runs } = withRuns([name]);
  const outside = path.join(box.root, "precious");
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "keep.txt"), "keep");
  fs.symlinkSync(outside, path.join(runs, name, "workspace"));
  const ran = await box.cli(["prune"]);
  expect(ran.status, ran.stderr).toBe(0);
  expect(left(runs)).toEqual([]);
  expect(fs.readFileSync(path.join(outside, "keep.txt"), "utf8")).toBe("keep");
});

test("prune refuses a runs directory that is a symbolic link", async () => {
  const box = sandbox();
  const state = box.env["SKILL_EVALS_STATE_DIR"] ?? "";
  const outside = path.join(box.root, "elsewhere");
  fs.mkdirSync(path.join(outside, nameOf(30)), { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  fs.symlinkSync(outside, path.join(state, "runs"));
  const ran = await box.cli(["prune"]);
  expect(ran.status).toBe(USAGE_ERROR);
  expect(ran.stderr).toContain("symbolic link");
  expect(fs.readdirSync(outside)).toHaveLength(1);
});

test("prune with an empty runs directory says there is nothing to prune", async () => {
  const { box } = withRuns([]);
  const ran = await box.cli(["prune"]);
  expect(ran.status, ran.stderr).toBe(0);
  expect(ran.stdout.trim()).toBe(NOTHING);
});

test("prune with no runs directory says there is nothing to prune and creates none", async () => {
  const box = sandbox();
  const ran = await box.cli(["prune", "--dry-run"]);
  expect(ran.status, ran.stderr).toBe(0);
  expect(ran.stdout.trim()).toBe(NOTHING);
  expect(fs.existsSync(box.env["SKILL_EVALS_STATE_DIR"] ?? "")).toBe(false);
});

test("prune says there is nothing to prune when every directory is newer than --older-than", async () => {
  const { box, runs } = withRuns([nameOf(1)]);
  const ran = await box.cli(OLD_ONLY);
  expect(ran.status, ran.stderr).toBe(0);
  expect(ran.stdout.trim()).toBe(NOTHING);
  expect(left(runs)).toHaveLength(1);
});

test("prune never touches an --out directory outside the state directory", async () => {
  const { box } = withRuns([]);
  const out = path.join(box.root, "mine", nameOf(30));
  fs.mkdirSync(out, { recursive: true });
  const ran = await box.cli(["prune", "--out", out]);
  expect(ran.status).toBe(USAGE_ERROR);
  expect(fs.existsSync(out)).toBe(true);
});
