import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { listOf } from "./cases/case-roots.js";
import type { Runs } from "./approval-cases.js";
import type { Approval } from "./approval-words.js";
import { programName } from "./program-name.js";
import { wordsOf } from "./approval-words.js";
import { UsageError } from "./scope.js";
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
      // Readline draws its question again on each key that edits the answer, so it gets the last line only.
      const last = question.lastIndexOf("\n") + 1;
      output.write(question.slice(0, last));
      const lines = createInterface({ input, output });
      try {
        // Ctrl-C, Ctrl-D and the end of the input close the terminal with no answer, which is not a yes.
        const closed = once(lines, "close").then(() => "");
        return await Promise.race([
          lines.question(question.slice(last)),
          closed,
        ]);
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") return "";
        throw error;
      } finally {
        lines.close();
      }
    },
  };
}

/**
 * Names the key that the approval of a case is kept under.
 * @param digest - The digest of the folders and the config file.
 * @param id - The case's id.
 * @param runs - The part of the case that was approved; absent for all of it.
 * @returns The key. An approval of a part is not one of the case, whose prompts nobody was shown.
 */
const keyOf = (digest: string, id: string, runs?: Runs): string =>
  `${digest} ${id}${runs === undefined ? "" : `: ${runs}`}`;

/**
 * Makes sure that someone has agreed to run what cases hold. The prompts run unattended with full permissions and the
 * commands run as the user, so a case that this machine has not seen is shown and asked about first. A yes covers what
 * was shown: the selected cases, or the part of them that runs.
 * @param what - The cases, their directories and what of them is about to run.
 * @param how - How to ask.
 * @param how.automatic - Leave --cases out of the list command, because the search or the config file finds the same
 *   folders again.
 * @param how.yes - `--yes`: run without asking, and without remembering.
 * @param how.terminal - Where the question goes. Default: the process's streams.
 * @param how.env - The environment that names the state directory. Default: the process's.
 * @throws {UsageError} When a case or a file of code is new or changed and there is no terminal and no `--yes`, or the answer is no.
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
  const known = approvals(file);
  const code = Object.entries(what.code ?? {}).filter(
    ([key]) => !Object.hasOwn(known, key),
  );
  const unseen = what.cases.filter(
    ({ id }) =>
      !Object.hasOwn(known, keyOf(digest, id)) &&
      !Object.hasOwn(known, keyOf(digest, id, what.runs)),
  );
  if (unseen.length === 0 && code.length === 0) return;
  const terminal = how.terminal ?? processTerminal();
  const { question, refusal } = wordsOf(what, {
    unseen,
    code: code.map(([, name]) => name),
    automatic: how.automatic ?? false,
    program: programName(how.env ?? process.env),
  });
  if (!terminal.interactive) throw new UsageError(refusal);
  const answer = await terminal.ask(question);
  if (!YES.test(answer)) throw new UsageError("not approved; nothing was run");
  const where = what.casesDirs
    .map((dir) => fs.realpathSync.native(dir))
    .join(", ");
  const agreed = unseen.map(({ id }) => [keyOf(digest, id, what.runs), where]);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      `${JSON.stringify({ ...known, ...Object.fromEntries([...code, ...agreed]) }, null, INDENT)}\n`,
    );
  } catch (error) {
    console.error(
      `skill-evals: warning: could not save the approval in ${file}: ${error instanceof Error ? error.message : String(error)}; approved for this run only`,
    );
  }
}
