import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { listOf } from "./cases/case-roots.js";
import { UsageError } from "./scope.js";
import { clean } from "./show-text.js";
import type { Code } from "./subject/subject-code.js";
import { namesOf } from "./subject/subject-code.js";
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
        // Ctrl-C, Ctrl-D and the end of the input close the terminal with no answer, which is not a yes.
        const closed = once(lines, "close").then(() => "");
        return await Promise.race([lines.question(question), closed]);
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
 * Words the question, and the refusal where no one can answer it.
 * @param asks - What is not approved yet.
 * @param asks.named - The cases directories; null when they are approved and only code is new.
 * @param asks.show - The command that prints the cases.
 * @param asks.code - The files of code that are not approved; "" for none.
 * @param asks.count - The number of selected cases.
 * @returns Both texts.
 */
function wordsOf(asks: {
  named: string | null;
  show: string;
  code: string;
  count: number;
}): { question: string; refusal: string } {
  const { named, show, code } = asks;
  const cases = `${String(asks.count)} ${asks.count === 1 ? "case" : "cases"}`;
  const holds = `the skills under test hold code that the agent can run with full permissions${named === null ? ", new or changed since you approved them" : ""}: ${code}`;
  const run = `Run these ${cases}? [y/N] `;
  const note =
    code === ""
      ? ""
      : `Note: ${holds}\nA change to this code asks again. A change to text, such as SKILL.md, does not.\n`;
  return named === null
    ? {
        question: `${note}${run}`,
        refusal: `${holds}. Read it, then run again with --yes`,
      }
    : {
        question: `${note}${named} has not been approved (see them with "${show}"). ${run}`,
        refusal: `${named} has not been approved: its prompts run unattended with full permissions${code === "" ? "" : `, and ${holds}`}. Read them with "${show}", then run again with --yes`,
      };
}

/**
 * Makes sure that someone has agreed to run the prompts of a cases directory. The prompts run unattended with full
 * permissions, so a directory that this machine has not seen is asked about first.
 * @param what - The cases directories and how many of their cases are about to run.
 * @param what.casesDirs - Every directory that holds cases.
 * @param what.count - The number of selected cases.
 * @param what.configFile - The project's config file, which is part of what is approved.
 * @param what.code - The code that the subjects hold. Each file is approved on its own, so that a question names only
 *   what is new. Text such as SKILL.md is not part of it: a question for each edit would be answered without reading.
 * @param how - How to ask.
 * @param how.automatic - Leave --cases out of the list command, because the search or the config file finds the same
 *   folders again.
 * @param how.yes - `--yes`: run without asking, and without remembering.
 * @param how.terminal - Where the question goes. Default: the process's streams.
 * @param how.env - The environment that names the state directory. Default: the process's.
 * @throws {UsageError} When the directory or a file of code is new or changed and there is no terminal and no `--yes`, or the answer is no.
 */
export async function requireApproved(
  what: {
    casesDirs: string[];
    count: number;
    configFile?: string | null;
    code?: Code;
  },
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
  const casesKnown = Object.hasOwn(known, digest);
  if (casesKnown && code.length === 0) return;
  const terminal = how.terminal ?? processTerminal();
  const { question, refusal } = wordsOf({
    named: casesKnown ? null : what.casesDirs.join(", "),
    show: [
      "skill-evals list",
      ...(how.automatic ? [] : what.casesDirs).map((dir) => `--cases ${dir}`),
      "--show-prompts",
    ].join(" "),
    code: clean(namesOf(code.map(([, name]) => name))),
    count: what.count,
  });
  if (!terminal.interactive) throw new UsageError(refusal);
  const answer = await terminal.ask(question);
  if (!YES.test(answer)) throw new UsageError("not approved; nothing was run");
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      `${JSON.stringify({ ...known, ...Object.fromEntries(code), [digest]: what.casesDirs.map((dir) => fs.realpathSync.native(dir)).join(", ") }, null, INDENT)}\n`,
    );
  } catch (error) {
    console.error(
      `skill-evals: warning: could not save the approval in ${file}: ${error instanceof Error ? error.message : String(error)}; approved for this run only`,
    );
  }
}
