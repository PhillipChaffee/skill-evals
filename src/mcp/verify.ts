import fs from "node:fs";
import type { Harness, Parsed, TranscriptEvent } from "../harnesses/shared.js";
import { isObject, messageOf } from "../scope.js";
import { resultsByCall } from "../transcript.js";
import { canonical } from "../tree-hash.js";
import { finishJournal } from "./journal.js";
import { mergeMockLog } from "./merge.js";
import type { McpStarted } from "./stage.js";
import { seal } from "./stage.js";
import { toolKey, type McpCall } from "./types.js";

type ObservedCall = { name: string; input: unknown; index: number };
type CallInterval = { start: number; end: number; signature: string };
const REPLY_MISMATCH = "inputs or replies differ";

/** What reading the mock log after a run came to. */
export interface MockLogRead {
  /** What the adapter read, with the logged calls merged in for an adapter whose stream cannot show them. */
  parsed: Parsed;
  /** The log's text; null for a case with no servers. */
  mcpLog: string | null;
  /** Why the run cannot be trusted, which makes it invalid; empty when the log and the stream agree. */
  mcpProblems: string[];
}

/** Staged MCP verification context, optionally carrying prompt turn indices for discovery receipts. */
export type McpExpectation =
  | McpStarted
  | { started: McpStarted; promptTurns?: readonly number[] | undefined }
  | null;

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
 * Finds per-tool count discrepancies between observed stream calls and journaled calls.
 * @param observed - MCP calls extracted from the parsed stream.
 * @param calls - Verified calls read from the journal.
 * @returns Human-readable count discrepancies, empty when counts match.
 */
function countDifferences(
  observed: ObservedCall[],
  calls: McpCall[],
): string[] {
  const seen = tally(observed.map((call) => call.name));
  const logged = tally(calls.map(({ server, tool }) => toolKey(server, tool)));
  const names = [...new Set([...seen.keys(), ...logged.keys()])].sort();
  return names
    .filter((name) => (seen.get(name) ?? 0) !== (logged.get(name) ?? 0))
    .map(
      (name) =>
        `${name}: the stream shows ${String(seen.get(name) ?? 0)}, the log ${String(logged.get(name) ?? 0)}`,
    );
}

/**
 * Matches exact stream evidence to journal admissions without imposing an order on overlaps.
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

/**
 * Compares all stream MCP calls against the journal with exact content and overlap-aware admission order.
 * @param parsed - What the adapter read from the stream.
 * @param calls - Verified calls from the journal.
 * @returns Discrepancy messages, empty when stream and journal agree.
 */
function compareCompleteStream(parsed: Parsed, calls: McpCall[]): string[] {
  const observed = parsed.toolCalls.flatMap((call, index) =>
    call.kind === "mcp" ? [{ ...call, index }] : [],
  );
  const differing = countDifferences(observed, calls);
  const problems =
    differing.length > 0
      ? differing
      : orderedDifferences(parsed.transcript, calls, observed);
  return problems.length === 0
    ? []
    : [`the mock log and the stream disagree: ${problems.join("; ")}`];
}

/**
 * Compares stream MCP calls targeting the staged servers against the journal as multisets.
 * @param parsed - What the adapter read from the stream.
 * @param calls - Verified calls from the journal.
 * @param servers - Staged server names whose calls the stream reports.
 * @returns Discrepancy messages, empty when stream and journal agree.
 */
function compareReportedStream(
  parsed: Parsed,
  calls: McpCall[],
  servers: readonly string[],
): string[] {
  const observed = parsed.toolCalls.flatMap((call, index) =>
    call.kind === "mcp" && servers.some((s) => call.name.startsWith(`${s}.`))
      ? [{ ...call, index }]
      : [],
  );
  const differing = countDifferences(observed, calls);
  const problems =
    differing.length > 0
      ? differing
      : answerDifferences(parsed, calls, observed);
  return problems.length === 0
    ? []
    : [`the mock log and the stream disagree: ${problems.join("; ")}`];
}

/**
 * Reads attempt state from the private journal, which must exist even with no calls.
 * @param started - The journal to read and the original playback snapshot.
 * @param promptTurns - The prompt indices requiring discovery receipts, when applicable.
 * @returns The publicly exportable call rows and any reason the journal cannot be trusted.
 */
function checkedJournal(
  started: McpStarted,
  promptTurns?: readonly number[],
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
  return finishJournal(raw, started.source, promptTurns);
}

const unpackExpectation = (
  expectation: McpExpectation,
): {
  started: McpStarted | null;
  promptTurns?: readonly number[] | undefined;
} =>
  expectation === null
    ? { started: null }
    : "started" in expectation
      ? expectation
      : { started: expectation };

/**
 * Reads the mock log after the run and verifies stream agreement according to the adapter's `mcpEvidence` policy.
 * @param harness - The adapter.
 * @param parsed - What the adapter read from the stream.
 * @param expectation - Staged servers (optionally paired with prompt turn indices), or null when none were staged.
 * @returns The log's text, the stream (merged or not), and the problems.
 */
export function withMockLog(
  harness: Pick<Harness, "capabilities" | "mcpEvidence" | "mcpToolName">,
  parsed: Parsed,
  expectation: McpExpectation,
): MockLogRead {
  const { started, promptTurns } = unpackExpectation(expectation);
  const evidence = harness.mcpEvidence ?? "stream";
  if (started === null) {
    const unexpected =
      evidence === "complete" &&
      parsed.toolCalls.some(({ kind }) => kind === "mcp");
    return {
      parsed,
      mcpLog: null,
      mcpProblems: unexpected
        ? ["the stream shows MCP calls but no mock servers were staged"]
        : [],
    };
  }
  if (evidence === "complete" && promptTurns === undefined) {
    return {
      parsed,
      mcpLog: "",
      mcpProblems: [
        "complete MCP evidence requires promptTurns for discovery verification",
      ],
    };
  }
  const { calls, problems } = checkedJournal(started, promptTurns);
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
  if (evidence === "log") {
    return {
      parsed: mergeMockLog(parsed, calls, harness.mcpToolName),
      mcpLog,
      mcpProblems: problems,
    };
  }
  const extra =
    evidence === "complete"
      ? compareCompleteStream(parsed, calls)
      : compareReportedStream(parsed, calls, started.source.servers);
  return { parsed, mcpLog, mcpProblems: [...problems, ...extra] };
}
