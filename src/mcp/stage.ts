import fs from "node:fs";
import path from "node:path";
import type { Harness } from "../harnesses/shared.js";
import { messageOf, tempDir } from "../scope.js";
import { snapshot } from "../snapshot.js";
import { canonical, sha256 } from "../tree-hash.js";
import { CALLS_LOG_ENV } from "./server.js";
import {
  toolKey,
  type McpCatalog,
  type McpResponse,
  type McpServerEntry,
} from "./types.js";

/** The name of the log file inside a run's mock directory. */
const LOG_NAME = "calls.log";

/** A run's mock servers, copied out of the case. */
export interface StagedMcp {
  /** The run's own temporary directory, outside the workspace and the home. */
  dir: string;
  /** The file every server appends its calls to; only the servers' environment names it. */
  log: string;
  /** The servers, ready for `Harness.registerMcp`. */
  servers: McpServerEntry[];
  /** A hash of every file of the directory but the log, taken before the harness starts; `startMcp` sets it. */
  sealed: string;
  /** Removes the directory. */
  dispose: () => void;
}

/**
 * Hashes what the harness's servers run from: the script, the tool files and the config, not the log they write.
 * @param dir - The run's mock directory.
 * @returns The hash. A change to any file, an added file included, changes it.
 */
export function seal(dir: string): string {
  const files = snapshot(dir, (relative) => relative === LOG_NAME);
  return sha256(canonical(Object.fromEntries(files)));
}

/**
 * Makes the text of the server script that goes into a run: without its shebang, comments and blank lines, so that
 * nothing in it says what it is for or whose it is.
 * @param source - The script as this package ships it.
 * @returns The same program without comments.
 */
const neutral = (source: string): string =>
  source
    .replace(/^#!.*\n/, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^[ \t]*\/\/.*\n/gm, "")
    .replace(/\n\s*\n/g, "\n");

/**
 * Writes the mock server's program into the run's directory, so that the command the agent can read names neither this
 * package nor its sources. The program imports nothing of the package at run time.
 * @param dir - The run's mock directory.
 * @returns The executable and its leading arguments; the server's name, directory and replies file follow.
 */
function stageCommand(dir: string): { command: string; args: string[] } {
  const original = path.extname(import.meta.filename);
  // `.mts` and `.mjs` are always ES modules, wherever the copy lies.
  const ext = original === ".ts" ? ".mts" : ".mjs";
  for (const name of ["playback", "server"]) {
    const source = path.join(import.meta.dirname, `${name}${original}`);
    fs.writeFileSync(
      path.join(dir, `${name}${ext}`),
      neutral(fs.readFileSync(source, "utf8")).replaceAll(
        '"./playback.js"',
        `"./playback${ext}"`,
      ),
    );
  }
  return { command: process.execPath, args: [path.join(dir, `server${ext}`)] };
}

/**
 * Materializes the selected contracts and replies without exposing their source paths.
 * @param source - The case's resolved catalog.
 * @returns The staged servers.
 */
export function stageMcp(source: McpCatalog): StagedMcp {
  const temp = tempDir("svc-");
  const log = path.join(temp.dir, LOG_NAME);
  const repliesFile = path.join(temp.dir, "replies.json");
  try {
    // The sandbox binds this one file writable inside the read-only directory.
    fs.writeFileSync(log, "");
    const { command, args } = stageCommand(temp.dir);
    const replies = new Map<string, readonly McpResponse[]>();
    const servers: McpServerEntry[] = [];
    for (const [name, tools] of Object.entries(source.tools)) {
      const dir = path.join(temp.dir, "servers", name);
      fs.mkdirSync(dir, { recursive: true });
      for (const [tool, { sequence, ...contract }] of Object.entries(tools)) {
        fs.writeFileSync(path.join(dir, `${tool}.json`), canonical(contract));
        replies.set(toolKey(name, tool), sequence);
      }
      servers.push({
        name,
        command,
        args: [...args, name, dir, repliesFile],
        env: { [CALLS_LOG_ENV]: log },
      });
    }
    fs.writeFileSync(
      repliesFile,
      canonical({ mcpResponses: Object.fromEntries(replies) }),
    );
    return { dir: temp.dir, log, servers, sealed: "", dispose: temp.dispose };
  } catch (error) {
    temp.dispose();
    throw error;
  }
}

/** What starting a run's mock servers came to. */
export interface McpStarted {
  /** The staged servers. */
  staged: StagedMcp;
  /** What every call should have answered, independent of the writable journal. */
  source: McpCatalog;
  /** Why the run cannot start, which makes it invalid; null when the servers are registered. */
  failure: string | null;
}

/**
 * Stages a run's mock servers and tells the harness about them.
 * @param harness - The adapter; one without `registerMcp` cannot run a case that has mock servers.
 * @param source - The case's mock servers.
 * @param dirs - The run's home and workspace, which the adapter may read.
 * @param dirs.home - The throwaway home.
 * @param dirs.workspace - The directory the agent works in.
 * @returns The staged servers, which the caller disposes, and why registering failed, if it did.
 */
export function startMcp(
  harness: Pick<Harness, "id" | "registerMcp">,
  source: McpCatalog,
  dirs: { home: string; workspace: string },
): McpStarted {
  const staged = stageMcp(source);
  if (harness.registerMcp === undefined) {
    return {
      staged,
      source,
      failure: `${harness.id} cannot register MCP servers`,
    };
  }
  try {
    harness.registerMcp(staged.servers, { dir: staged.dir, ...dirs });
    // Sealed once everything the servers read is in place, so that an edit made while the agent runs is seen.
    staged.sealed = seal(staged.dir);
    return { staged, source, failure: null };
  } catch (error) {
    return {
      staged,
      source,
      failure: `could not register the MCP servers for ${harness.id}: ${messageOf(error)}`,
    };
  }
}
