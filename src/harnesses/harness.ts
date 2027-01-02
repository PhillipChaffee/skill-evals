import type { Capability } from "../capabilities.js";
import type { HistoryAdapter } from "../history/history-types.js";
import type { McpRegistration, McpServerEntry } from "../mcp/types.js";
import type {
  Provided,
  Stripped,
  SubjectOptions,
} from "../subject/subject-options.js";
import type { Loaded } from "./loaded.js";
import type { RulesFile, RulesTarget } from "./rules.js";
import type { Invoke, TurnState } from "./turn-input.js";
import type {
  Invocation,
  LoadedSubject,
  Parsed,
  RunInput,
  ToolCall,
} from "./shared.js";

/** What a run gets of one login file. */
export interface LoginCopy {
  /** The text of the run's file; null when the user's holds no login. */
  text: string | null;
  /** When the login ends, in milliseconds since 1970; null when the file does not say. */
  expiresAt: number | null;
}

/** What an adapter may look at before the first run. */
export interface Preflight {
  /** The environment a run would get, with a throwaway home that holds the copied login. */
  env: Record<string, string>;
  /** The user's own login files, whether they exist or not. */
  sources: string[];
  /** The home folders that the cases bring. */
  homes: string[];
  platform: string;
  /** The user's id; null where there is none. */
  uid: number | null;
  /** Runs the CLI in that environment and returns its standard output. */
  ask: (args: string[]) => Promise<string>;
}

/** The adapter of one coding-agent CLI or local SDK runtime. */
export interface Harness extends HistoryAdapter {
  id: string;
  /** The name of the executable on PATH (or the Node runtime for an SDK-backed worker). */
  bin: string;
  /** Login files to copy into the throwaway home, relative to the user's home. */
  authFiles: string[];
  /** How a run gets the login. Absent: `authFiles` are copied as they are, from the user's home. */
  login?: {
    /** The user's variable that moves the directory of the login files, and that directory in a home without it. */
    dir: { variable: string; path: string };
    /**
     * Takes from a login file what a run may have: never a refresh token that works once, because a run that spends it
     * signs the user out of their own agent.
     */
    copy: (text: string) => LoginCopy;
    /** The arguments of a command that asks no model and renews the login in the user's own home when it is about to end. */
    renew: string[];
    /** Variables that carry a login of their own, which the harness prefers to the one in the file. */
    variables: string[];
  };
  /**
   * Finds, before the first run, what would stop every run. It asks no model.
   * @returns What is wrong and what the user can do about it, or null.
   */
  preflight?: (asked: Preflight) => Promise<string | null>;
  /** Additional login paths to protect without copying them into the throwaway home. */
  protectedAuthPaths?: string[];
  /**
   * What the harness keeps of its own on the operator's machine, which a run must never change; the
   * `no_writes_outside_workspace` check hashes it before and after. Absent: the adapter names none. Name what a person
   * edits to change the harness's behaviour, not what the harness writes as it works: a live session writes the latter
   * every turn.
   * @param env - The operator's environment, for a variable that moves the harness's directory.
   * @returns The paths, each relative to the home or absolute. For a JSON file, `json` lists the key paths to hash, with `*`
   *   for any one key (`projects.*.mcpServers`), because the rest of the file changes while a session runs.
   */
  canaries?: (
    env: Record<string, string | undefined>,
  ) => { path: string; json?: string[] }[];
  /** Variables of the user's environment that carry the harness's login or choose its provider; they reach it by name. */
  authEnv: string[];
  /**
   * The API key that the harness uses, and bills, even when a subscription login is there, and the variable that can
   * carry that login besides `authFiles`. Absent: the harness has no such pair.
   */
  keyOverLogin?: { key: string; login: string };
  /**
   * More login variables, such as a cloud's keys, by the variable that makes the harness use them. They and that variable
   * reach it only while that variable is on (`1`, `true`, `yes` or `on`).
   */
  authEnvWith?: Readonly<Record<string, string[]>>;
  /** The variables of `authEnv` without which the harness cannot start at all. A command stops before any run when one is not set. */
  requiredEnv?: string[];
  /**
   * The files, relative to the user's home, where a person sets up the harness's providers and that a run does not get.
   * The message of a run that fails at the login names one that exists.
   */
  ownConfig?: string[];
  /** Variables that no process of the harness gets, whatever the config's `env` says, because they change where it looks. */
  scrubEnv?: string[];
  /** What the adapter can observe or do, each proven by a parser test on a stream. A case that needs more is not applicable. */
  capabilities: ReadonlySet<Capability>;
  /**
   * The revision of the command line the adapter builds, from 1. A change to the arguments that can change what a run
   * does, such as a new flag, raises it, so that a stored result made with the earlier command line is not reused. The
   * run key carries it for a revision above 1 only, so the keys of earlier runs stay what they were.
   */
  argvRevision: number;
  /**
   * Says why the harness would load nothing of a plugin subject. Absent: it loads any plugin directory.
   * @param dir - The plugin directory.
   * @returns What the plugin lacks; null for one that it loads.
   */
  pluginFault?: (dir: string) => string | null;
  /** Directories of the run's home that the harness fills with packages, which `--keep-workspaces` leaves out. */
  caches?: string[];
  /** How far the adapter is proven: a real model ran the verification cases, or only a few of them, or no run confirmed it (see agents/verified). */
  status: "real-model" | "limited" | "unverified";
  invocation: (input: RunInput) => Invocation;
  /**
   * True when `invocation` starts the harness with no tools at all when it is given `noTools`, which the judge session
   * asks for, since the judge reads text that the agent wrote. Absent: the harness has no such switch, and a judge on it
   * keeps its tools, so a command refuses it as judge unless `--sandbox` or `--judge-api` is used.
   */
  noTools?: boolean;
  /**
   * The text that a user types to invoke a skill: the harness's own syntax, such as `/skill args`. Required for
   * an adapter with the `userInvoke` capability, which declares it only once the syntax is confirmed from the CLI.
   * @param invoke - The skill, and the arguments the user gives it.
   * @returns The prompt to send.
   */
  userInvocation?: (invoke: Invoke) => string;
  /**
   * Whether the adapter reads a cost from the stream. False for a harness whose stream states none: `--max-cost`
   * cannot count its runs, so the command refuses it.
   */
  reportsCost: boolean;
  /**
   * Tells whether the error of a finished run is a rate limit, so that the run may be tried again after a wait
   * (`--retries`). Absent: never. A used-up allowance is not one: no wait within a run brings it back.
   */
  isRateLimit?: (error: string) => boolean;
  /**
   * The file that a read-kind call targets, so that path extraction stays in the adapter.
   * @returns The path as the agent wrote it, which may be relative to the workspace; null for a call that names none,
   *   and for every call of a harness that has no read kind.
   */
  pathOf: (call: ToolCall) => string | null;
  /**
   * Not supported yet: only `asked_user` and `reply` turns read the text, and they need `askUser`, which no shipped
   * adapter declares. Reads what a question-kind call asks, from its input, for an adapter with a question tool.
   * Absent: the question is the whole input as JSON.
   * @returns The question text; null for an input that the adapter cannot read.
   */
  questionText?: (input: unknown) => string | null;
  /**
   * The skill that a skill-kind call names, with any plugin prefix still on it. Absent: the first string among the
   * arguments `skill`, `name` and `id`.
   */
  skillOf?: (call: ToolCall) => string | null;
  /**
   * Finds the skill copies that the harness itself made during setup, which `invocation` could not place because they
   * do not exist until the setup steps have run. Called after them and before the prompt.
   * @returns Skill name to the directory of its copy, with none for a missing one. The run adds them to `placed`.
   */
  placedAfterSetup?: (input: RunInput) => Record<string, string>;
  /**
   * Tells the harness about the mock MCP servers of a case, for an adapter with the `mcp` capability, which declares it
   * only once registration is verified. Called once per run before the harness starts. It writes the config into
   * `dir`, and `invocation` passes that directory to the harness as `mcpDir`.
   * @param servers - The servers, each with the command that starts it and the environment only that server gets.
   * @param input - The run's mock directory, which is outside the workspace and the home, and the run's home and workspace.
   * @throws {Error} When the config cannot be written; the run is then invalid.
   */
  registerMcp?: (servers: McpServerEntry[], input: McpRegistration) => void;
  /**
   * How a harness with the `mcp` capability proves its mock MCP calls.
   * `stream` (the default): the stream shows them, so the mock log is a cross-check and disagreement invalidates the run.
   * `complete`: requires per-prompt discovery receipts plus complete, admission-order-consistent stream evidence.
   */
  mcpEvidence?: "stream" | "complete";
  /**
   * Reads what the harness kept in the run's home and left out of its stream, such as what its subagents did, for a
   * harness whose stream is not the whole run. Called after each process ends and before its stream is read. Absent:
   * the stream is whole.
   * @returns Values that the run adds to the end of the stream, one JSON line for each, where `parse` reads them. For a
   *   part that cannot be read, a value that `parse` reports as the run's error: an incomplete record is never scored.
   */
  completeStream?: (run: EndedProcess) => unknown[] | Promise<unknown[]>;
  /**
   * Finds the last provider error in what the harness wrote to standard error, for a harness that logs it there and
   * keeps trying, so that the stream shows nothing. A run that times out names it.
   * @returns The error, and whether the harness would now only wait, which ends the run with that error; null for none.
   */
  loggedError?: (stderr: string) => { error: string; final: boolean } | null;
  /** May throw on a stream it does not understand; the caller reports that as a failed run. */
  parse: (stdout: string) => Parsed;
  /**
   * Counts turns as the stream arrives, so that the runner can stop a run at `maxTurns`. Required for an adapter
   * with the `turnGrouping` capability. A turn is a main-thread assistant turn as that adapter's `turn` numbering has
   * it; a subagent's turns never count. Called once per line of standard output that is a JSON value, in order.
   * @param line - One parsed line of the stream.
   * @param state - Raises `turns` when the line begins a turn that the stream has not shown before.
   */
  countTurns?: (line: unknown, state: TurnState) => void;
  /**
   * Names what the harness reported that does not come from the subject, for a harness whose report needs more than
   * the shared rule. Absent: `foreignDefault`.
   */
  foreign?: (loaded: Loaded, subject: LoadedSubject | null) => string[];
  /**
   * How the adapter isolates a run, for an adapter with the `isolated` capability. `invocation` uses these same
   * `args` and `env` when the run is isolated.
   */
  isolation?: Isolation;
  /** Why a harness without `isolation` cannot run `--isolated`, for the docs. */
  isolationGap?: string;
  /**
   * Where each of a subject's rule files goes, for an adapter with the `rules` capability, which declares it only once
   * the mechanism is confirmed against the CLI or SDK runtime. A pure function: the loader uses it to refuse a rule that would land on a
   * file of a case's workspace or home.
   * @param files - The rule files and the instruction file.
   * @returns One place for each file, in the same order.
   */
  rulesTargets?: (files: RulesFile[]) => RulesTarget[];
  /**
   * Installs a subject's rule files the way the harness reads them: a native rules directory, an instruction-file
   * import, or both. Required for an adapter with the `rules` capability. Called once per run, before the
   * harness starts; it never overwrites a file.
   * @param files - The rule files and the instruction file, in the run's copy of the subject.
   * @param input - The run's home and workspace.
   * @returns What it installed, as `home/<path>` or `workspace/<path>`, in the order of `files`.
   * @throws {Error} When a place is taken or a file cannot be copied; the run is then invalid.
   */
  installRules?: (
    files: RulesFile[],
    input: Pick<RunInput, "home" | "workspace">,
  ) => string[];
  /**
   * Removes what the options of a subject spec switch off (`hooks=off`, `agents=off`, `agents=except:<glob>`) from an
   * export, which is a copy. Present for an adapter that knows where its harness reads hook configuration and agent
   * definitions from; a spec that asks for such an option is a usage error for a harness without it.
   * @param dir - The export.
   * @param options - The options of the subject spec.
   * @returns The names of the agents and skills it removed, which a run checks the harness did not load anyway.
   * @throws {UsageError} When a file that holds hooks or agents cannot be read as it must be.
   */
  strip?: (dir: string, options: SubjectOptions) => Stripped;
  /**
   * Lists the agents and the hooks that a subject's export gives the harness, so that a comparison leaves out a check of
   * one that the other side does not have. Present for an adapter that has `strip`. It changes nothing.
   * @param dir - The export, after `strip`.
   * @returns The names of the agents and the events of the hooks.
   * @throws {UsageError} When a file that holds hooks or agents cannot be read as it must be.
   */
  provided?: (dir: string) => Provided;
  /**
   * Names what a finished run left in the run's home that the run did not place, such as skills the account synced
   * there. The report of what loaded does not show them. Called while the home still exists.
   */
  strays?: (run: {
    home: string;
    placed: Record<string, string> | undefined;
  }) => string[];
}

/** A harness process that ended, for `completeStream`. */
export interface EndedProcess {
  /** What it wrote. */
  stdout: string;
  stderr: string;
  /** The run's home, which still exists. */
  home: string;
  /** True when it did not end by itself with exit code 0: the stream may then lack what was still going on. */
  cut: boolean;
  /**
   * Runs the harness again, in the same home and under the same sandbox, to print what it kept. It asks no model.
   * @param args - The arguments.
   * @returns What it wrote to standard output.
   * @throws {Error} Why it failed.
   */
  ask: (args: string[]) => Promise<string>;
}

/** The switches that make a harness load nothing but the subject, and what the run record proves of that. */
export interface Isolation {
  /** Command-line arguments added when the run is isolated. */
  args: string[];
  /** Environment variables added when the run is isolated. */
  env: Record<string, string>;
  /** What the report of what loaded covers. */
  proves: string;
  /** What no switch removes and the report does not show. */
  notProven: string;
  /** Markdown bullet list of what the switches do and what was read in the CLI, for the docs. */
  notes: string;
}

/**
 * Lists every login path to exclude from case homes, archives, and command checks.
 * @param harness - The adapter's copied and protected paths.
 * @returns The paths relative to a home.
 */
export const loginPaths = (
  harness: Pick<Harness, "authFiles" | "protectedAuthPaths">,
): string[] => [...harness.authFiles, ...(harness.protectedAuthPaths ?? [])];

/**
 * Tells whether a harness that should report what it loaded left out plugins or skills.
 * @param harness - The adapter.
 * @param loaded - What it reported.
 * @returns True for a harness with `loadedReport` whose plugins or skills are null. Such a report proves nothing.
 */
export const reportMissing = (
  harness: Pick<Harness, "capabilities">,
  loaded: Loaded,
): boolean =>
  harness.capabilities.has("loadedReport") &&
  (loaded.paths === null || loaded.skills === null);
