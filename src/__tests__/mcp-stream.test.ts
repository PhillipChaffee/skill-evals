import { spawnSync } from "node:child_process";
import { expect, test } from "vitest";
import { startMcp } from "../mcp/stage.js";
import { withMockLog } from "../mcp/verify.js";
import {
  STREAM_MCP,
  UNUSED_REGISTRATION,
  planted,
} from "../testing/mcp-planted.js";
import { lines, parseText } from "../testing/streams.js";

const CLAUDE = "claude-code";

test.each([
  {
    name: "detects a different reply even when call counts and inputs agree",
    scripted: "t",
    observed: "a different answer",
    isError: false,
    problems: [
      "the mock log and the stream disagree: tracker.get: inputs or replies differ",
    ],
  },
  {
    name: "knows the notice Claude Code writes in place of an empty reply",
    scripted: "",
    observed: "(mcp__tracker__get completed with no output)",
    isError: false,
    problems: [],
  },
  {
    name: "does not take that notice for a reply that has text",
    scripted: "t",
    observed: "(mcp__tracker__get completed with no output)",
    isError: false,
    problems: [
      "the mock log and the stream disagree: tracker.get: inputs or replies differ",
    ],
  },
  {
    name: "does not compare reply text Claude Code persisted to disk",
    scripted: "t".repeat(51_000),
    observed:
      "Error: result (51,000 characters across 1 line) exceeds maximum allowed tokens. Output has been saved to /tmp/tool-results/one.txt",
    isError: true,
    problems: [],
  },
  {
    name: "does not compare the preview Claude Code returned in place of a reply",
    scripted: "t".repeat(51_000),
    observed:
      "<persisted-output>\nOutput too large (51KB). Full output saved to: /tmp/tool-results/one.txt\n\nPreview (first 2KB):\nt…\n</persisted-output>",
    isError: false,
    problems: [],
  },
])(
  "the stream cross-check $name",
  ({ scripted, observed, isError, problems }) => {
    const { source, dirs } = planted(scripted);
    const started = startMcp(UNUSED_REGISTRATION, source, dirs);
    try {
      const server = started.staged.servers[0];
      if (!server) throw new Error("no staged server");
      const request = {
        id: 1,
        method: "tools/call",
        params: { name: "get", arguments: {} },
      };
      const child = spawnSync(server.command, server.args, {
        input: `${JSON.stringify(request)}\n`,
        env: server.env,
      });
      expect(child.status, child.stderr.toString()).toBe(0);
      const call = {
        type: "tool_use",
        id: "one",
        name: "mcp__tracker__get",
        input: {},
      };
      const reply = {
        type: "tool_result",
        tool_use_id: "one",
        content: observed,
        is_error: isError,
      };
      const parsed = parseText(
        CLAUDE,
        lines(
          { type: "assistant", message: { content: [call] } },
          { type: "user", message: { content: [reply] } },
        ),
      );
      const result = withMockLog(STREAM_MCP, parsed, { started });
      expect(result.mcpProblems).toEqual(problems);
    } finally {
      started.staged.dispose();
    }
  },
);

test("a call that a hook stopped needs no journal entry, and any other call without one is a problem", () => {
  const { source, dirs } = planted();
  const started = startMcp(UNUSED_REGISTRATION, source, dirs);
  const use = {
    type: "tool_use",
    id: "one",
    name: "mcp__tracker__get",
    input: {},
  };
  const problemsOf = (content: string, denied: object[]): string[] => {
    const back = { type: "tool_result", tool_use_id: "one", is_error: true };
    const parsed = parseText(
      CLAUDE,
      lines(
        { type: "assistant", message: { content: [use] } },
        { type: "user", message: { content: [{ ...back, content }] } },
        { type: "result", result: "x", permission_denials: denied },
      ),
    );
    return withMockLog(STREAM_MCP, parsed, { started }).mcpProblems;
  };
  try {
    expect(
      problemsOf("PreToolUse:mcp__tracker__get hook error: [x]: no", [
        { tool_name: use.name, tool_use_id: "one" },
      ]),
    ).toEqual([]);
    expect(problemsOf("MCP error -32000: Connection closed", [])).toEqual([
      "the mock log and the stream disagree: tracker.get: the stream shows 1, the log 0",
    ]);
  } finally {
    started.staged.dispose();
  }
});

test("an empty MCP error is empty, and the same words from another tool stay", () => {
  const outputOf = (name: string) =>
    parseText(
      CLAUDE,
      lines(
        {
          type: "assistant",
          message: { content: [{ type: "tool_use", id: "one", name }] },
        },
        {
          type: "user",
          message: {
            content: [
              {
                type: "tool_result",
                tool_use_id: "one",
                content: "Command failed with no output",
                is_error: true,
              },
            ],
          },
        },
      ),
    ).transcript[1]?.output;
  expect(outputOf("mcp__tracker__get")).toBe("");
  expect(outputOf("Bash")).toBe("Command failed with no output");
});
