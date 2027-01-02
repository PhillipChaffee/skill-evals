import fs from "node:fs";
import path from "node:path";
import type { ExecResult } from "../exec.js";
import { exec } from "../exec.js";
import { runtimeOf } from "../harnesses/runtime.js";
import type { Harness, Invocation, RunInput } from "../harnesses/shared.js";
import type { Confinement } from "../os-sandbox.js";
import { confine } from "../os-sandbox.js";
import { tempDir } from "../scope.js";

// How long a harness may take to print one session that it kept.
const ASK_SECONDS = 60;

/** What starts a harness process. */
interface Start {
  harness: Harness;
  bin: string;
  timeoutSeconds: number;
  sandbox?: Confinement | undefined;
  input: Pick<RunInput, "home" | "workspace" | "mcpDir">;
  invocation: Invocation;
  /** Makes the whole environment from the variables that the sandbox sets. */
  environment: (sandbox: Record<string, string>) => Record<string, string>;
  /** Called with each chunk of standard output; "stop" ends the process. */
  onStdout: ((chunk: string) => "continue" | "stop") | undefined;
}

/** What a harness process left. */
interface Left {
  result: ExecResult;
  /** Its stream, with what the adapter found in the run's home. */
  stdout: string;
  failure: string | null;
  durationMs: number;
}

/**
 * Builds a command of the harness, inside the sandbox if there is one.
 * @param start - What the process is started from.
 * @param args - The harness's arguments.
 * @returns The command, with the directory and the environment it runs in.
 */
function commandOf(start: Start, args: string[]) {
  const { input, sandbox, bin } = start;
  const inside = confine(
    sandbox,
    { bin, args },
    { workspace: input.workspace, home: input.home, mcp: input.mcpDir },
  );
  return {
    bin: inside.bin,
    args: inside.args,
    options: { cwd: input.workspace, env: start.environment(inside.env) },
  };
}

/**
 * Runs the harness again to print something it kept. The output goes to a file, because a harness that exits right
 * after a long write loses the end of it on a pipe (OpenCode 1.19.6 does, past 128 KiB).
 * @param start - What the run's own process was started from.
 * @param asked - The harness's arguments.
 * @returns Its standard output.
 * @throws {Error} When it fails.
 */
async function ask(start: Start, asked: string[]): Promise<string> {
  const { bin, args, options } = commandOf(start, asked);
  const dir = tempDir("tmp-");
  try {
    const file = path.join(dir.dir, "out");
    const { failure } = await exec(
      "/bin/sh",
      ["-c", 'out=$1; shift; exec "$@" > "$out"', "sh", file, bin, ...args],
      { ...options, timeoutSeconds: ASK_SECONDS },
    );
    if (failure !== null) throw new Error(failure);
    return fs.readFileSync(file, "utf8");
  } finally {
    dir.dispose();
  }
}

/**
 * Adds to a harness's stream what its adapter finds in the run's home.
 * @param start - What the process was started from.
 * @param ended - The process that ended.
 * @returns The stream, with the additions as lines at its end.
 */
async function wholeStream(start: Start, ended: ExecResult): Promise<string> {
  const { stdout, stderr, exit } = ended;
  const added = await start.harness.completeStream?.({
    stdout,
    stderr,
    home: start.input.home,
    cut: exit !== 0,
    ask: (args) => ask(start, args),
  });
  if (!added?.length) return stdout;
  const gap = stdout === "" || stdout.endsWith("\n") ? "" : "\n";
  return `${stdout}${gap}${added.map((one) => `${JSON.stringify(one)}\n`).join("")}`;
}

/**
 * Watches standard error for an error that the harness logs and then waits on.
 * @param harness - The adapter, which may know such an error.
 * @returns `onStderr` for the process, which asks for a stop when waiting is no use; and `judged`, which puts the
 *   error in the result of the process: as the failure of one that was stopped for it, and after that of a timeout.
 */
function watchErrors(harness: Harness) {
  let read = "";
  let last: { error: string; final: boolean } | null = null;
  return {
    onStderr: (chunk: string): "continue" | "stop" => {
      read += chunk;
      last = harness.loggedError?.(read) ?? null;
      return last?.final ? "stop" : "continue";
    },
    judged: (result: ExecResult): ExecResult => {
      if (last === null) return result;
      if (result.stopped && last.final) {
        return { ...result, stopped: false, failure: last.error };
      }
      return result.kind === "timeout"
        ? {
            ...result,
            failure: `${String(result.failure)}; the last error that ${harness.id} logged: ${last.error}`,
          }
        : result;
    },
  };
}

/**
 * Runs a harness process to its end.
 * @param start - The harness, its command line and its environment.
 * @returns How it ended, its whole stream, why it failed if it did, and how long it took, which leaves out the time
 *   spent to complete the stream.
 */
export async function runHarness(start: Start): Promise<Left> {
  const { harness, invocation, sandbox } = start;
  const { bin, args, options } = commandOf(start, invocation.args);
  const began = Date.now();
  const errors = watchErrors(harness);
  const ended = await exec(bin, args, {
    ...options,
    timeoutSeconds: start.timeoutSeconds,
    stdin: invocation.stdin,
    // Whatever the agent left running goes with it, so a background process cannot hold the run until its time limit.
    reapOnExit: true,
    onStdout: start.onStdout,
    ...(harness.loggedError && { onStderr: errors.onStderr }),
  });
  const result = errors.judged(ended);
  const durationMs = Date.now() - began;
  const diagnosed =
    sandbox &&
    result.failure !== null &&
    runtimeOf(harness.id)?.diagnoseSandboxFailure?.(
      invocation.args,
      sandbox,
      result.stderr,
    );
  return {
    result,
    stdout: await wholeStream(start, result),
    failure: diagnosed || result.failure,
    durationMs,
  };
}
