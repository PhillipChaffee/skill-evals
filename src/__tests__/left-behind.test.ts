import fs from "node:fs";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { exec } from "../exec.js";
import { tempDir } from "../scope.js";
import { scoreArgs, scriptedCase } from "../testing/budget.js";
import { gone } from "../testing/limits.js";
import { readResults, sandbox } from "../testing/sandbox.js";

const COST_USD = 0.25;
const FOREVER = "setInterval(() => {}, 1000)";

/**
 * Writes a script that starts a process in a session of its own, as Claude Code starts a shell command, and then ends
 * or waits.
 * @param pidFile - Gets the id of the process that was started.
 * @param then - What the script does next.
 * @returns The code of the script.
 */
const starter = (pidFile: string, then: string): string => `
  const child = require("node:child_process").spawn(process.execPath,
    ["-e", ${JSON.stringify(FOREVER)}], { detached: true, stdio: "ignore" });
  child.unref();
  require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));
  ${then}`;

/**
 * Makes the step of a scripted agent that runs a node script in the workspace.
 * @param box - The sandbox, which gets the script.
 * @param code - The code of the script.
 * @returns The step.
 */
function runs(box: ReturnType<typeof sandbox>, code: string) {
  const command = `node ${box.write("bin/step.cjs", code)}`;
  return { call: { name: "Bash", input: { command }, exec: true } };
}

/**
 * Scores one case whose agent takes one step and then does what the case asks.
 * @param step - Makes the step.
 * @returns The command's result, and the run's record.
 */
async function scoredAfter(
  step: (box: ReturnType<typeof sandbox>) => ReturnType<typeof runs>,
) {
  const box = sandbox();
  scriptedCase(box, "alpha", { costUsd: COST_USD, before: [step(box)] });
  const temp = path.join(box.root, "scratch");
  fs.mkdirSync(temp);
  const ran = await box.cli(scoreArgs(box, "results"), { TMPDIR: temp });
  const [record] = readResults(path.join(box.root, "results")).records;
  return { ran, record, left: fs.readdirSync(temp) };
}

test("a timeout ends a command that the harness started in a session of its own", async () => {
  const box = sandbox();
  const pidFile = path.join(box.root, "pid");
  const ended = await exec(
    process.execPath,
    ["-e", starter(pidFile, FOREVER)],
    { cwd: box.root, env: {}, timeoutSeconds: 1 },
  );
  expect(ended.kind).toBe("timeout");
  const pid = Number(fs.readFileSync(pidFile, "utf8"));
  await expect.poll(() => gone(pid)).toBe(true);
});

test.runIf(process.platform === "linux")(
  "what an agent left running ends with its run, also when its parent exited before",
  async () => {
    let pidFile = "";
    const { record } = await scoredAfter((box) => {
      pidFile = path.join(box.root, "pid");
      return runs(box, starter(pidFile, ""));
    });
    expect(record?.score).toBe(1);
    const pid = Number(fs.readFileSync(pidFile, "utf8"));
    await expect.poll(() => gone(pid)).toBe(true);
  },
);

test("a read-only tree in the home, such as Go's module cache, costs the run neither its score nor its price", async () => {
  const { ran, record, left } = await scoredAfter((box) =>
    runs(
      box,
      `const fs = require("node:fs");
       const dir = process.env.HOME + "/go/pkg/mod";
       fs.mkdirSync(dir, { recursive: true });
       fs.writeFileSync(dir + "/go.mod", "module x");
       fs.chmodSync(dir, 0o555);`,
    ),
  );
  expect(record, ran.stderr).toMatchObject({ score: 1, costUsd: COST_USD });
  expect(left).toEqual([]);
});

test("a temp directory that cannot be removed is a warning that names it", () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const made = tempDir("tmp-");
  const remove = vi.spyOn(fs, "rmSync").mockImplementation(() => {
    throw new Error("EBUSY: no");
  });
  try {
    made.dispose();
    expect(error).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith(expect.stringContaining(made.dir));
  } finally {
    remove.mockRestore();
    error.mockRestore();
    fs.rmdirSync(made.dir);
  }
});
