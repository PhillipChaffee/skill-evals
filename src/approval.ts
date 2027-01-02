import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { listOf } from "./cases/case-roots.js";
import { UsageError } from "./scope.js";
import { clean } from "./show-text.js";
import { canonical, hashTree, sha256 } from "./tree-hash.js";

const APPROVED_FILE = "approved.json";
const YES = /^\s*y(es)?\s*$/i;
const INDENT = 2;

/** How a command talks to the person who runs it. */
export interface Terminal {
  /** True when standard input is a terminal that someone can answer on. */
  interactive: boolean;
  /** Writes the question and reads one line. */
  ask: (question: string) => Promise<string>;
}

/**
 * Finds the directory where skill-evals keeps what it remembers.
 * @param env - The environment to read. Default: the process's.
 * @returns `$SKILL_EVALS_STATE_DIR`, else `$XDG_STATE_HOME/skill-evals`, else `~/.local/state/skill-evals`.
 */
export function stateDir(
  env: Record<string, string | undefined> = process.env,
): string {
  const own = env["SKILL_EVALS_STATE_DIR"];
  if (own) return own;
  const xdg = env["XDG_STATE_HOME"];
  return xdg
    ? path.join(xdg, "skill-evals")
    : path.join(os.homedir(), ".local", "state", "skill-evals");
}

/**
 * Reads a file's text.
 * @param file - A path.
 * @returns The text; null when there is no such file.
 */
function textOf(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

/**
 * Hashes cases directories as the approval knows them.
 * @param casesDirs - One directory, or every directory that holds cases.
 * @param configFile - The project's config file, whose `env`, `judgeUrl` and `rules` change what a run does; absent: none.
 * @returns The sha256 of the directories' real paths and content and the config file's content, so that moving one
 *   or changing a file makes it a new set. For one directory the digest is what it was before there could be more.
 */
export const digestOf = (
  casesDirs: string | string[],
  configFile?: string | null,
): string => {
  const config = configFile ? textOf(configFile) : null;
  const dirs = listOf(casesDirs);
  const [only] = dirs;
  const where =
    dirs.length === 1 && only !== undefined
      ? { path: fs.realpathSync.native(only), content: hashTree(only) }
      : {
          paths: dirs.map((dir) => fs.realpathSync.native(dir)),
          contents: dirs.map((dir) => hashTree(dir)),
        };
  return sha256(
    canonical({ ...where, config: config === null ? null : sha256(config) }),
  );
};

/**
 * Reads the approvals.
 * @param file - `approved.json` in the state directory.
 * @returns The approved digests, each with the path it was approved at; empty when the file is missing or unreadable.
 */
function approvals(file: string): Record<string, string> {
  try {
    const read: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    return read !== null && typeof read === "object" && !Array.isArray(read)
      ? (read as Record<string, string>)
      : {};
  } catch {
    return {};
  }
}

/**
 * Makes a terminal of the process's own streams.
 * @param input - Where the answer is read from. Default: standard input.
 * @param output - Where the question is written. Default: standard error, which keeps a report on standard output clean.
 * @returns A terminal that writes its question to `output` and reads one line from `input`.
 */
export function processTerminal(
  input: NodeJS.ReadStream = process.stdin,
  output: NodeJS.WriteStream = process.stderr,
): Terminal {
  return {
    // A stream that is no terminal has no `isTTY` at all.
    interactive: (input as { isTTY?: boolean }).isTTY === true,
    ask: async (question) => {
      const lines = createInterface({ input, output });
      try {
        return await lines.question(question);
      } finally {
        lines.close();
      }
    },
  };
}

/** What is about to happen that someone must have agreed to. */
interface Approval {
  /** Every directory that holds cases. */
  casesDirs: string[];
  /** The number of selected cases. */
  count: number;
  /** The project's config file, which is part of what is approved. */
  configFile?: string | null;
  /** The part of the cases that runs; absent for all of it, prompts included. */
  runs?: "command checks" | "setup steps" | undefined;
  /** What the options give away of this machine, one line each, from `exposureLines`. */
  exposes?: string[] | undefined;
}

/**
 * Writes the command that shows what is about to run.
 * @param casesDirs - Every directory that holds cases.
 * @param automatic - True to leave --cases out, because the search or the config file finds the same folders again.
 * @returns The command line.
 */
const showCommand = (casesDirs: string[], automatic: boolean): string =>
  [
    "skill-evals list",
    ...(automatic ? [] : casesDirs).map((dir) => `--cases ${dir}`),
    "--show-prompts",
  ].join(" ");

/**
 * Makes sure that someone has agreed to run what the cases of a directory hold. The prompts run unattended with full
 * permissions and the commands run as the user, so a directory that this machine has not seen is asked about first.
 * @param what - The cases directories and what of them is about to run.
 * @param how - How to ask.
 * @param how.automatic - Leave --cases out of the list command, because the search or the config file finds the same
 *   folders again.
 * @param how.yes - `--yes`: run without asking, and without remembering.
 * @param how.terminal - Where the question goes. Default: the process's streams.
 * @param how.env - The environment that names the state directory. Default: the process's.
 * @throws {UsageError} When the directory is new or changed and there is no terminal and no `--yes`, or the answer is no.
 */
export async function requireApproved(
  what: Approval,
  how: {
    automatic?: boolean;
    yes?: boolean | undefined;
    terminal?: Terminal | undefined;
    env?: Record<string, string | undefined> | undefined;
  },
): Promise<void> {
  if (how.yes) return;
  const file = path.join(stateDir(how.env), APPROVED_FILE);
  const digest = digestOf(what.casesDirs, what.configFile);
  if (Object.hasOwn(approvals(file), digest)) return;
  const named = clean(what.casesDirs.join(", "));
  const show = clean(showCommand(what.casesDirs, how.automatic ?? false));
  const { runs, exposes = [] } = what;
  const terminal = how.terminal ?? processTerminal();
  if (!terminal.interactive) {
    const risks = [
      runs === undefined
        ? "its prompts run unattended with full permissions"
        : `its ${runs} run as you, on this machine`,
      ...exposes,
    ];
    throw new UsageError(
      `${named} has not been approved: ${risks.join("; ")}. Read them with "${show}", then run again with --yes`,
    );
  }
  const cases =
    what.count === 1 ? "this case" : `these ${String(what.count)} cases`;
  const part = runs === undefined ? "" : `the ${runs} of `;
  const answer = await terminal.ask(
    [
      ...exposes.map((line) => `- ${line}\n`),
      `${named} has not been approved (see ${runs === undefined ? "them" : `its ${runs}`} with "${show}"). Run ${part}${cases}? [y/N] `,
    ].join(""),
  );
  if (!YES.test(answer)) throw new UsageError("not approved; nothing was run");
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      `${JSON.stringify({ ...approvals(file), [digest]: what.casesDirs.map((dir) => fs.realpathSync.native(dir)).join(", ") }, null, INDENT)}\n`,
    );
  } catch (error) {
    console.error(
      `skill-evals: warning: could not save the approval in ${file}: ${error instanceof Error ? error.message : String(error)}; approved for this run only`,
    );
  }
}
