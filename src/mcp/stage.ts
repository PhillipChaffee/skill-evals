import fs from "node:fs";
import path from "node:path";
import type { Harness, Parsed, TranscriptEvent } from "../harnesses/shared.js";
import { isObject, messageOf, tempDir } from "../scope.js";
import { snapshot } from "../snapshot.js";
import { resultsByCall } from "../transcript.js";
import { canonical, sha256 } from "../tree-hash.js";
import { finishJournal } from "./journal.js";
import { mergeMockLog } from "./merge.js";
import {
  toolKey,
  type McpCall,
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
function seal(dir: string): string {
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
 * Writes the mock server's script into the run's directory under a neutral name, so that the command the agent can read
 * names neither this package nor its sources. The script imports nothing of the package at run time.
 * @param dir - The run's mock directory.
 * @returns The executable and its leading arguments; the server's name, directory and replies file follow.
 */
function stageCommand(dir: string): { command: string; args: string[] } {
  // `.mts` and `.mjs` are always ES modules, wherever the copy lies.
  const ext = path.extname(import.meta.filename) === ".ts" ? ".mts" : ".mjs";
  const script = path.join(dir, `server${ext}`);
  const original = path.extname(import.meta.filename);
  const source = path.join(import.meta.dirname, `mock-server${original}`);
  fs.writeFileSync(script, neutral(fs.readFileSync(source, "utf8")));
  return { command: process.execPath, args: [script] };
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
        env: { CALLS_LOG: log },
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

/**
 * Counts calls by `<server>.<tool>`.
 * @param names - One name for each call.
 * @returns Name to the number of calls.
 */
function tally(names: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return counts;
}

/**
 * Compares the calls the stream shows with the calls the mock servers logged.
 * @param parsed - What the adapter read from the stream.
 * @param calls - What the mock servers logged.
 * @param servers - Legacy adapters compare only these servers. Null requires complete evidence for every MCP call.
 * @returns Discrepancies in counts, content, or (for complete evidence) proven call order.
 */
function disagreement(
  parsed: Parsed,
  calls: McpCall[],
  servers: readonly string[] | null,
): string[] {
  const observed = parsed.toolCalls.flatMap((call, index) =>
    call.kind === "mcp" &&
    (servers === null || servers.some((s) => call.name.startsWith(`${s}.`)))
      ? [{ ...call, index }]
      : [],
  );
  const seen = tally(observed.map((call) => call.name));
  const logged = tally(calls.map(({ server, tool }) => toolKey(server, tool)));
  const names = [...new Set([...seen.keys(), ...logged.keys()])].sort();
  const differing = names
    .filter((name) => (seen.get(name) ?? 0) !== (logged.get(name) ?? 0))
    .map(
      (name) =>
        `${name}: the stream shows ${String(seen.get(name) ?? 0)}, the log ${String(logged.get(name) ?? 0)}`,
    );
  const problems =
    differing.length > 0
      ? differing
      : servers === null
        ? orderedDifferences(parsed.transcript, calls, observed)
        : answerDifferences(parsed, calls, observed);
  return problems.length === 0
    ? []
    : [`the mock log and the stream disagree: ${problems.join("; ")}`];
}

type ObservedCall = { name: string; input: unknown; index: number };
type CallInterval = { start: number; end: number; signature: string };
const REPLY_MISMATCH = "inputs or replies differ";

/**
 * Matches exact stream evidence to journal admissions without imposing an order on overlaps.
 * A call is eligible only if it starts before the earliest outstanding result; otherwise one of its predecessors
 * is still outstanding. Among equal eligible calls, take the earliest result: an equal call with a later result
 * cannot be a predecessor of any call that could occur before the earlier result, so the two matches can swap.
 * @param transcript - The stream supplying both endpoints of each call.
 * @param calls - The journal's verified calls, in admission order.
 * @param observed - The stream's MCP calls and their positions among all tool calls.
 * @returns The first contradiction, if any.
 */
function orderedDifferences(
  transcript: TranscriptEvent[],
  calls: McpCall[],
  observed: ObservedCall[],
): string[] {
  const starts = transcript.filter(({ type }) => type === "tool_call");
  const results = resultsByCall(transcript);
  const outstanding: CallInterval[] = [];
  for (const { name, input, index } of observed) {
    const start = starts[index];
    const result = results.get(index);
    if (
      !start ||
      !isObject(input) ||
      typeof result?.output !== "string" ||
      result.truncated ||
      typeof result.isError !== "boolean"
    )
      return [`${name}: ${REPLY_MISMATCH}`];
    outstanding.push({
      start: start.index,
      end: result.index,
      signature: canonical([name, input, result.output, result.isError]),
    });
  }
  outstanding.sort((a, b) => a.end - b.end);
  for (const { server, tool, input, response } of calls) {
    const name = toolKey(server, tool);
    const expected = canonical([name, input, response.text, response.isError]);
    const earliestEnd = outstanding[0]?.end ?? Infinity;
    const matches = ({ signature }: CallInterval) => signature === expected;
    const next = outstanding.findIndex(
      (call) => call.start < earliestEnd && matches(call),
    );
    if (next === -1)
      return [
        `${name}: ${outstanding.some(matches) ? "the stream contradicts journal admission order" : REPLY_MISMATCH}`,
      ];
    outstanding.splice(next, 1);
  }
  return [];
}

/**
 * Builds a signature at each level of completeness seen by the adapter.
 * @param call - The qualified name and arguments.
 * @param output - The complete text if observed.
 * @param isError - The observed outcome if present.
 * @returns Canonical signatures for the evidence that can be compared.
 */
function signatures(
  call: unknown[],
  output?: string,
  isError?: boolean,
): string[] {
  const rows = [call];
  if (output !== undefined) {
    rows.push([...call, output]);
    if (isError !== undefined) rows.push([...call, output, isError]);
  }
  return rows.map(canonical);
}

/**
 * Compares input and answer multisets at each level the stream can observe.
 * @param parsed - The parsed harness events.
 * @param calls - The journal's verified calls.
 * @param observed - The stream's calls and their positions among all tool calls.
 * @returns The qualified names whose observed inputs or replies cannot be accounted for.
 */
function answerDifferences(
  parsed: Parsed,
  calls: McpCall[],
  observed: ObservedCall[],
): string[] {
  const available = tally(
    calls.flatMap(({ server, tool, input, response }) =>
      signatures(
        [toolKey(server, tool), input],
        response.text,
        response.isError,
      ),
    ),
  );
  const results = resultsByCall(parsed.transcript);
  const differing = new Set<string>();
  for (const { name, input, index } of observed) {
    const result = results.get(index);
    for (const signature of signatures(
      [name, input ?? {}],
      result?.truncated ? undefined : result?.output,
      result?.isError,
    )) {
      const left = available.get(signature) ?? 0;
      if (left === 0) differing.add(name);
      else available.set(signature, left - 1);
    }
  }
  return [...differing].sort().map((name) => `${name}: ${REPLY_MISMATCH}`);
}

/** What reading the mock log after a run came to. */
export interface MockLogRead {
  /** What the adapter read, with the logged calls merged in for an adapter whose stream cannot show them. */
  parsed: Parsed;
  /** The log's text; null for a case with no servers. */
  mcpLog: string | null;
  /** Why the run cannot be trusted, which makes it invalid; empty when the log and the stream agree. */
  mcpProblems: string[];
}

/**
 * Reads the mock log after the run. For an adapter whose stream shows MCP calls the log is only a cross-check: the
 * stream is never changed, and a log that does not match it, with extra, missing or forged lines, is a problem. For an
 * adapter whose `mcpCalls` is `log` the logged calls are merged into the transcript.
 * @param harness - The adapter.
 * @param parsed - What the adapter read from the stream.
 * @param started - The run's mock servers; null for a case with none.
 * @param requiredTurns - Prompt indices requiring a discovery receipt from every staged server.
 * @returns The log's text, the stream (merged or not), and the problems.
 */
// The optional fourth argument preserves callers that do not require receipts.
// eslint-disable-next-line max-params
export function withMockLog(
  harness: Pick<
    Harness,
    "capabilities" | "mcpCalls" | "mcpToolName" | "mcpDiscovery"
  >,
  parsed: Parsed,
  started: McpStarted | null,
  requiredTurns?: readonly number[],
): MockLogRead {
  if (started === null)
    return {
      parsed,
      mcpLog: null,
      mcpProblems:
        harness.mcpDiscovery === "journal" &&
        parsed.toolCalls.some(({ kind }) => kind === "mcp")
          ? ["the stream shows MCP calls but no mock servers were staged"]
          : [],
    };
  const { calls, problems } = checkedJournal(started, requiredTurns);
  const mcpLog = calls.map((call) => `${JSON.stringify(call)}\n`).join("");
  if (
    started.failure === null &&
    seal(started.staged.dir) !== started.staged.sealed
  ) {
    problems.push("the mock servers' files were changed during the run");
  }
  if (!harness.capabilities.has("mcp")) {
    return { parsed, mcpLog, mcpProblems: problems };
  }
  if (harness.mcpCalls === "log") {
    const merged = mergeMockLog(parsed, calls, harness.mcpToolName);
    return { parsed: merged, mcpLog, mcpProblems: problems };
  }
  return {
    parsed,
    mcpLog,
    mcpProblems: [
      ...problems,
      ...disagreement(
        parsed,
        calls,
        harness.mcpDiscovery === "journal" ? null : started.source.servers,
      ),
    ],
  };
}

/**
 * Reads attempt state from the private journal, which must exist even with no calls.
 * @param started - The journal to read and the original playback snapshot.
 * @param requiredTurns - The prompt indices requiring discovery receipts.
 * @returns The publicly exportable call rows and any reason the journal cannot be trusted.
 */
function checkedJournal(
  started: McpStarted,
  requiredTurns?: readonly number[],
): ReturnType<typeof finishJournal> {
  let raw: string;
  try {
    if (!fs.lstatSync(started.staged.log).isFile()) {
      return {
        calls: [],
        problems: ["the mock journal is not a regular file"],
      };
    }
    raw = fs.readFileSync(started.staged.log, "utf8");
  } catch (error) {
    return {
      calls: [],
      problems: [`could not read the mock journal: ${messageOf(error)}`],
    };
  }
  return finishJournal(raw, started.source, requiredTurns);
}
