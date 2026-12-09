import {
  nextReply,
  normalizeArgs,
  parseJournalLine,
  type AdmissionRecord,
  type CompletionRecord,
} from "./mock-server.js";
import type { McpAnswer, McpCall, McpCatalog, QueuedTool } from "./types.js";

interface TrackedAdmission {
  record: AdmissionRecord;
  expected: McpAnswer | null;
  completed: McpAnswer | null;
  valid: boolean;
}

interface ReplayState {
  admissions: Map<string, TrackedAdmission>;
  indices: Map<string, number>;
  problems: string[];
}

/**
 * Splits a raw journal into newline-framed lines and detects an unframed trailing row.
 * @param raw - The entire contents of the attempt's `calls.log` file.
 * @returns Every newline-terminated line, plus whether trailing bytes lacked a final newline.
 */
function splitJournal(raw: string): { framed: string[]; unframed: boolean } {
  if (raw === "") return { framed: [], unframed: false };
  const parts = raw.split("\n");
  const unframed = parts.pop() !== "";
  return { framed: parts, unframed };
}

/**
 * Looks up a declared tool in the case's MCP catalog using own-property checks.
 * @param catalog - The case's resolved MCP catalog.
 * @param server - Server name from an admission record.
 * @param tool - Tool name from an admission record.
 * @returns The tool's contract and sequence, or undefined when undeclared.
 */
function lookupTool(
  catalog: McpCatalog,
  server: string,
  tool: string,
): QueuedTool | undefined {
  if (!Object.hasOwn(catalog.tools, server)) return undefined;
  const serverTools = catalog.tools[server];
  if (serverTools === undefined || !Object.hasOwn(serverTools, tool)) {
    return undefined;
  }
  return serverTools[tool];
}

/**
 * Records one admission in file order and replays its expected answer against the catalog.
 * @param record - Parsed admission record.
 * @param lineNo - 1-based line number in the journal.
 * @param context - The catalog and mutable replay state.
 * @param context.catalog - Case MCP catalog used to replay each tool's sequence.
 * @param context.state - Accumulated admissions, per-tool indices, and problems.
 */
function recordAdmission(
  record: AdmissionRecord,
  lineNo: number,
  context: { catalog: McpCatalog; state: ReplayState },
): void {
  const { catalog, state } = context;
  const existing = state.admissions.get(record.claim);
  if (existing !== undefined) {
    existing.valid = false;
    state.problems.push(
      `journal line ${String(lineNo)}: duplicate admission for claim "${record.claim}"`,
    );
    return;
  }
  const found = lookupTool(catalog, record.server, record.tool);
  if (found === undefined) {
    state.problems.push(
      `journal line ${String(lineNo)}: unknown tool "${record.server}.${record.tool}"`,
    );
    state.admissions.set(record.claim, {
      record,
      expected: null,
      completed: null,
      valid: false,
    });
    return;
  }
  const key = `${record.server}\0${record.tool}`;
  const current = state.indices.get(key) ?? 0;
  const step = nextReply(found.sequence, current, normalizeArgs(record.input));
  state.indices.set(key, step.next);
  state.admissions.set(record.claim, {
    record,
    expected: step.answer,
    completed: null,
    valid: true,
  });
}

/**
 * Pairs one completion record with its earlier admission and checks it against replay.
 * @param record - Parsed completion record.
 * @param lineNo - 1-based line number in the journal.
 * @param state - Accumulated admissions and problems.
 */
function recordCompletion(
  record: CompletionRecord,
  lineNo: number,
  state: ReplayState,
): void {
  const tracked = state.admissions.get(record.done);
  if (tracked === undefined) {
    state.problems.push(
      `journal line ${String(lineNo)}: completion for unknown claim "${record.done}"`,
    );
    return;
  }
  if (tracked.completed !== null) {
    tracked.valid = false;
    state.problems.push(
      `journal line ${String(lineNo)}: duplicate completion for claim "${record.done}"`,
    );
    return;
  }
  tracked.completed = record.response;
  if (
    tracked.expected !== null &&
    (record.response.text !== tracked.expected.text ||
      record.response.isError !== tracked.expected.isError)
  ) {
    tracked.valid = false;
    state.problems.push(
      `journal line ${String(lineNo)}: contradictory response for claim "${record.done}" (${tracked.record.server}.${tracked.record.tool})`,
    );
  }
}

/**
 * Verifies an attempt's raw call journal against the case catalog and projects valid completions.
 * @param raw - Full contents of the attempt's `calls.log` file.
 * @param catalog - The original immutable MCP catalog of the case.
 * @returns Valid completed calls projected to ordinary `McpCall` rows in admission order, plus every detected problem.
 */
export function finishJournal(
  raw: string,
  catalog: McpCatalog,
): { calls: McpCall[]; problems: string[] } {
  const state: ReplayState = {
    admissions: new Map<string, TrackedAdmission>(),
    indices: new Map<string, number>(),
    problems: [],
  };
  const { framed, unframed } = splitJournal(raw);
  framed.forEach((line, index) => {
    const lineNo = index + 1;
    const parsed = parseJournalLine(line);
    if (typeof parsed === "string") {
      state.problems.push(`journal line ${String(lineNo)}: ${parsed}`);
      return;
    }
    if ("claim" in parsed) {
      recordAdmission(parsed, lineNo, { catalog, state });
    } else {
      recordCompletion(parsed, lineNo, state);
    }
  });
  if (unframed) {
    state.problems.push(
      `journal line ${String(framed.length + 1)}: truncated record (missing trailing newline)`,
    );
  }
  const calls: McpCall[] = [];
  for (const entry of state.admissions.values()) {
    if (entry.completed === null) {
      state.problems.push(
        `incomplete admission for claim "${entry.record.claim}" (${entry.record.server}.${entry.record.tool})`,
      );
      continue;
    }
    if (!entry.valid) continue;
    calls.push({
      server: entry.record.server,
      tool: entry.record.tool,
      input: entry.record.input,
      response: entry.completed,
      at: entry.record.at,
    });
  }
  return { calls, problems: state.problems };
}
