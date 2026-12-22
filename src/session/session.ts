import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CanaryReport } from "../canaries.js";
import { watchCanaries } from "../canaries.js";
import { tempDir } from "../scope.js";
import type { RunEnd } from "./session-end.js";
import { inputOf } from "./session-attempt.js";
import type { Dirs, SessionInput, SessionResult } from "./session-attempt.js";
import { withPreamble } from "../history/history.js";
import type { Seeded } from "../history/history-plant.js";
import { UNSEEDED, plantHistory } from "../history/history-plant.js";
import type { RulesInstalled } from "../rules-install.js";
import { installRulesFor } from "../rules-install.js";
import type { McpStarted, MockLogRead } from "../mcp/stage.js";
import { startMcp, withMockLog } from "../mcp/stage.js";
import type { Snapshot } from "../snapshot.js";
import { snapshot } from "../snapshot.js";
import { endingOf, runProcess } from "./session-process.js";
import { runTurns } from "../turns/turns.js";
import type { PreparedRun } from "../workspace.js";
import { prepareRun } from "../workspace.js";

export type { SessionInput, SessionResult } from "./session-attempt.js";

// Login files hold secrets, so only the owner may read the copies.
const OWNER_READ_WRITE = 0o600;

/**
 * Gives the harness its login in the throwaway home.
 * @param authFiles - Paths relative to a home directory; one that the user's home lacks is skipped.
 * @param home - The throwaway home.
 */
function copyAuthFiles(authFiles: string[], home: string): void {
  for (const relative of authFiles) {
    const source = path.join(os.homedir(), relative);
    if (!fs.existsSync(source)) continue;
    const target = path.join(home, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(source, target);
    fs.chmodSync(target, OWNER_READ_WRITE);
  }
}

/** What `prepareOf` produced before the harness starts. */
interface Preparation {
  prepared: PreparedRun | null;
  failure: string | null;
  workspaceRules: RulesInstalled | null;
}

/**
 * Builds the workspace and installs workspace-only rules before taking the seed.
 * @param run - The case's layers, the selected rules and whether the run is kept.
 * @param dirs - The run's empty workspace and throwaway home.
 * @param dirs.workspace - The directory that the case's files are copied into.
 * @param dirs.home - The throwaway home that the setup steps get as `HOME`.
 * @returns Preparation, which has no case copies when there are no layers, and the workspace rules it installed.
 */
async function prepareOf(run: SessionInput, dirs: Dirs): Promise<Preparation> {
  const { harness, rules } = run;
  const targets = rules && harness.rulesTargets?.(rules);
  let workspaceRules: RulesInstalled | null = null;
  const beforeSeed =
    rules && targets?.length && targets.every((one) => one.root === "workspace")
      ? () => {
          workspaceRules = installRulesFor(harness, rules, dirs);
          return workspaceRules.failure;
        }
      : undefined;
  const prepared = run.layers
    ? await prepareRun(run.layers, dirs, {
        keepSeed: run.keepSeed ?? false,
        ...(beforeSeed && { beforeSeed }),
      })
    : null;
  const failure = prepared ? prepared.failure : (beforeSeed?.() ?? null);
  return { prepared, failure, workspaceRules };
}

/** What a session made of its prompt or its turns, before the workspace is read. */
type Done = Pick<
  SessionResult,
  | "stdout"
  | "durationMs"
  | "placedChanges"
  | "placed"
  | "homeSeed"
  | "turns"
  | "firstOutputMs"
  | "ending"
  | "userTurns"
  | "turnChanges"
> & { end: RunEnd };

/**
 * Runs the harness once for the case's single prompt.
 * @param run - The harness, the prompt, and what to load.
 * @param where - The run's directories, a failed setup step if one stopped the case, and what was planted.
 * @param where.dirs - Where the run is.
 * @param where.failure - Why the harness never starts; null when it does.
 * @param where.seeded - What planting the case's history left.
 * @returns What the process left, and how it ended.
 */
async function single(
  run: SessionInput,
  where: { dirs: Dirs; failure: string | null; seeded: Seeded },
): Promise<Done> {
  const message = withPreamble(where.seeded.preamble, run.prompt);
  const input = {
    ...inputOf(run, where.dirs, {
      prompt: message,
      turn: { index: 0, message, invoke: null, event: null },
      session: where.seeded.session,
    }),
    // Only the judge asks for no tools, and it sends a single prompt.
    ...(run.noTools === true &&
      run.harness.noTools === true && { noTools: true }),
  };
  const made = await runProcess(run, input, {
    failure: where.failure,
    prior: null,
  });
  const { attempt: ran, end } = made;
  return {
    ...ran,
    placed: ran.placed,
    end,
    ending: endingOf(end, made),
    userTurns: null,
    turnChanges: null,
  };
}

/** What `resultOf` makes a session result from. */
interface Made {
  seeded: Seeded;
  done: Done;
  /** The run's stream, and what the mock log said of it. */
  read: MockLogRead;
  dirs: Dirs;
  seed: Snapshot;
  prepared: PreparedRun | null;
  graderDir: string | null;
  rules: RulesInstalled | null;
  canaryChanges: CanaryReport | null;
}

/**
 * Gathers what a finished session produced.
 * @param run - The session's input.
 * @param made - The parts the session made.
 * @returns The result, which `session` hands to its callback while the directories still exist.
 */
function resultOf(run: SessionInput, made: Made): SessionResult {
  const { done, dirs, prepared } = made;
  return {
    seeded: made.seeded.history,
    stdout: done.stdout,
    parsed: made.read.parsed,
    error: done.end.error,
    durationMs: done.durationMs,
    stoppedBy: done.end.stoppedBy,
    turns: done.turns,
    firstOutputMs: done.firstOutputMs,
    ending: done.ending,
    userTurns: done.userTurns,
    turnChanges: done.turnChanges,
    workspace: dirs.workspace,
    seed: made.seed,
    placedChanges: done.placedChanges,
    home: dirs.home,
    homeSeed: done.homeSeed,
    placed: done.placed,
    seedDir: prepared?.seedDir ?? null,
    remoteDir: prepared?.remoteDir ?? null,
    graderDir: made.graderDir,
    rulesInstalled: run.rules ? (made.rules?.installed ?? []) : null,
    mcpServers: run.mcp?.servers ?? [],
    mcpLog: made.read.mcpLog,
    mcpProblems: made.read.mcpProblems,
    canaryChanges: made.canaryChanges,
  };
}

/**
 * Gives a session the directories that only it knows: its own temp directory, which the harness gets as `TMPDIR`, and,
 * under the sandbox, the run's fixture remotes and the mock log, which are writable although the directories around
 * them are not.
 * @param input - The session's input.
 * @param made - What the session made.
 * @param made.tmp - The run's temp directory.
 * @param made.prepared - The prepared workspace, which holds bare remotes when present.
 * @param made.mcp - The staged mock servers, which hold the call log when present.
 * @param made.workspaceRules - Workspace rules installed before the seed, when any.
 * @returns The input with its `tmp` and `projectRules`, and with the sandbox filled in when there is one.
 */
function confined(
  input: SessionInput,
  made: {
    tmp: string;
    prepared: PreparedRun | null;
    mcp: McpStarted | null;
    workspaceRules: RulesInstalled | null;
  },
): SessionInput {
  const { sandbox } = input;
  const projectRules = (made.workspaceRules?.installed.length ?? 0) > 0;
  const base = { ...input, tmp: made.tmp, projectRules };
  if (!sandbox) return base;
  return {
    ...base,
    sandbox: {
      ...sandbox,
      tmp: made.tmp,
      writable: made.prepared?.remoteDir ? [made.prepared.remoteDir] : [],
      appendable: made.mcp?.staged.log ? [made.mcp.staged.log] : [],
    },
  };
}

/**
 * Cross-checks the mock log against the stream, adding per-prompt discovery turns when the adapter requires receipts.
 * @param harness - The adapter.
 * @param done - What the prompt or turns produced.
 * @param mcp - The staged mock servers; null when the case has none.
 * @returns The mock log read and any problems.
 */
const readMockLog = (
  harness: SessionInput["harness"],
  done: Done,
  mcp: McpStarted | null,
): MockLogRead =>
  withMockLog(
    harness,
    done.end.parsed,
    mcp,
    harness.mcpDiscovery === "journal"
      ? (done.userTurns?.flatMap(({ kind, skipped, turn }) =>
          kind === "prompt" && skipped === null ? [turn - 1] : [],
        ) ?? [0])
      : undefined,
  );

/**
 * Primes the run: plants the case's history and sessions, then installs the subject's rules unless workspace rules
 * were already staged before the seed. Each runs only when every step before it succeeded.
 * @param run - The session's input, confined to its directories.
 * @param dirs - The run's home and workspace, and the mock servers' directory.
 * @param before - What the earlier steps left.
 * @param before.preparation - Preparation outcome and any workspace rules staged before seeding.
 * @param before.mcp - The mock servers; null when none were started.
 * @returns What was planted, the rules installed, and why the harness never starts: the first failure of the setup
 *   steps, the history, the rules and the mock servers, in that order; null when it starts.
 */
function primed(
  run: SessionInput,
  dirs: Dirs,
  before: { preparation: Preparation; mcp: McpStarted | null },
) {
  const { failure: setupFailure, workspaceRules } = before.preparation;
  const seeded = setupFailure === null ? plantHistory(run, dirs) : UNSEEDED;
  // The rules go in once, before the first process, so that every turn of the case reads them.
  const rules =
    workspaceRules ??
    (setupFailure === null && seeded.failure === null && run.rules
      ? installRulesFor(run.harness, run.rules, dirs)
      : null);
  const failure =
    setupFailure ??
    seeded.failure ??
    rules?.failure ??
    before.mcp?.failure ??
    null;
  return { seeded, rules, failure };
}

/**
 * Runs one prompt, or the turns of a case, in one harness, in a fresh home and workspace that are removed afterwards.
 * @param input - The harness, the prompt or turns, and what to load.
 * @param use - Reads the result while the workspace still exists.
 * @returns What `use` returns.
 */
export async function session<T>(
  input: SessionInput,
  use: (result: SessionResult) => T | Promise<T>,
): Promise<T> {
  const { harness } = input;
  const home = tempDir("home-");
  const workspace = tempDir("proj-");
  // Every run gets a temp directory of its own as TMPDIR, sandboxed or not, so that the agent finds no other run's files
  // and none of this tool's there. Under the sandbox it is the only one it may write to besides the two above.
  const tmp = tempDir("tmp-");
  let prepared: PreparedRun | null = null;
  let mcp: McpStarted | null = null;
  try {
    const place = { home: home.dir, workspace: workspace.dir };
    const preparation = await prepareOf(input, place);
    prepared = preparation.prepared;
    const seed = prepared?.seed ?? snapshot(workspace.dir);
    // Setup runs before the login files are in the home, so no step can read them.
    copyAuthFiles(harness.authFiles, home.dir);
    mcp =
      preparation.failure === null && input.mcp
        ? startMcp(harness, input.mcp, place)
        : null;
    const dirs = { ...place, ...(mcp && { mcp: mcp.staged.dir }) };
    const run = confined(input, {
      tmp: tmp.dir,
      prepared,
      mcp,
      workspaceRules: preparation.workspaceRules,
    });
    const { seeded, rules, failure } = primed(run, dirs, { preparation, mcp });
    const watched = run.canaries ? watchCanaries(run.canaries) : null;
    const done = run.turns
      ? await runTurns(run, { dirs, seed, failure, seeded })
      : await single(run, { dirs, failure, seeded });
    const canaryChanges = watched?.() ?? null;
    // Only now, with the agent gone, does the held-out directory exist anywhere the agent's tools could reach: in this
    // run's own temp directory, never in the shared one that a sibling run's agent can list.
    const graderDir = prepared?.copies?.copyGrader(tmp.dir) ?? null;
    const read = readMockLog(harness, done, mcp);
    return await use(
      resultOf(run, {
        seeded,
        done,
        read,
        dirs,
        seed,
        prepared,
        graderDir,
        rules,
        canaryChanges,
      }),
    );
  } finally {
    mcp?.staged.dispose();
    tmp.dispose();
    prepared?.dispose();
    home.dispose();
    workspace.dispose();
  }
}
