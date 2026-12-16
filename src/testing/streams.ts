import fs from "node:fs";
import type { CursorFrame } from "../harnesses/cursor-stream.js";
import { HARNESSES } from "../harnesses/index.js";
import type { Parsed, ToolCall } from "../harnesses/shared.js";
import { fixture } from "./sandbox.js";

/**
 * Normalizes a stream with one harness's adapter.
 * @param id - The harness.
 * @param stdout - What the harness wrote.
 * @returns What the adapter read.
 * @throws {Error} For an id that no harness has, and whatever the adapter throws on a stream it cannot read.
 */
export function parseText(id: string, stdout: string): Parsed {
  const harness = HARNESSES.find((candidate) => candidate.id === id);
  if (!harness) throw new Error(`no harness "${id}"`);
  return harness.parse(stdout);
}

/**
 * Normalizes a captured stream of `test/fixtures`.
 * @param id - The harness that wrote it.
 * @param name - The file name of the capture.
 * @returns What the adapter read.
 */
export const parse = (id: string, name: string): Parsed =>
  parseText(id, fs.readFileSync(fixture(name), "utf8"));

/**
 * Writes a stream by hand.
 * @param events - The events, in order.
 * @returns One JSON object per line.
 */
export const lines = (...events: unknown[]): string =>
  events.map((event) => JSON.stringify(event)).join("\n");

/** A synthetic end frame with no usage or session evidence. */
export const cursorEnd = {
  v: 1,
  type: "end",
  sessionId: null,
  finalText: "",
  tokens: null,
  error: null,
  hitMaxTurns: false,
} as const satisfies CursorFrame;

/**
 * Drops the agent of each call, for a test of what a stream's calls say besides who made them.
 * @param calls - The calls an adapter read.
 * @returns The calls without `agent`.
 */
export const withoutAgent = (calls: ToolCall[]): Partial<ToolCall>[] =>
  calls.map((call) => {
    const rest: Partial<ToolCall> = { ...call };
    delete rest.agent;
    return rest;
  });
