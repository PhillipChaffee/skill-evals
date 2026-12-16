import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { capture, FIRST, planted } from "../testing/capture.js";
import { fixture } from "../testing/sandbox.js";
import { lines, parseText } from "../testing/streams.js";

// The captured and hand-built streams of test/fixtures, with the harness that reads each.
const STREAMS = fs
  .readdirSync(path.dirname(fixture("README.md")))
  .filter((name) => name.endsWith(".stream.jsonl"))
  .map((name) => ({
    name,
    harness:
      ["claude-code", "codex", "cursor", "opencode", "pi"].find((id) =>
        name.startsWith(id),
      ) ?? "",
  }));

/**
 * Reads a fixture.
 * @param name - Its file name.
 * @returns Its text.
 */
const textOf = (name: string): string => fs.readFileSync(fixture(name), "utf8");

/**
 * Reduces a JSON value to its shape: every string leaf becomes "s", and a key that is an id becomes "<id>".
 * @param value - Parsed JSON.
 * @returns The same value with its strings replaced.
 */
const shapeOf = (value: unknown): unknown =>
  typeof value === "string"
    ? "s"
    : Array.isArray(value)
      ? value.map(shapeOf)
      : value !== null && typeof value === "object"
        ? Object.fromEntries(
            Object.entries(value).map(([key, one]) => [
              /^(?:id-\d{3}|toolu_scrubbed)$/.test(key) ? "<id>" : key,
              shapeOf(one),
            ]),
          )
        : value;

test.each(STREAMS)(
  "$name: the output has the shape of the input, and the adapter reads the same run from it",
  ({ name, harness }) => {
    const ran = capture([fixture(name)]);
    expect(ran.status, ran.stderr).toBe(0);
    const before = textOf(name).trimEnd().split("\n");
    const after = ran.stdout.trimEnd().split("\n");
    expect(after).toHaveLength(before.length);
    for (const [index, line] of before.entries()) {
      expect(shapeOf(JSON.parse(after[index] ?? "null"))).toEqual(
        shapeOf(JSON.parse(line)),
      );
    }
    const read = (text: string) => {
      const parsed = parseText(harness, text);
      return {
        finalText: parsed.finalText,
        calls: parsed.toolCalls.map(({ name: tool, kind, turn }) => ({
          tool,
          kind,
          turn,
        })),
        tokens: parsed.tokens,
        // An id in the text of an error is a placeholder after the script.
        error: parsed.error?.replace(/\bid-\d{3}\b|\breq_scrubbed\b/g, "ID"),
      };
    };
    expect(read(ran.stdout)).toEqual(read(textOf(name)));
  },
);

test.each(STREAMS)(
  "$name: nothing that names a person or a machine is left, and a second run changes nothing",
  ({ name }) => {
    const once = capture([fixture(name)]).stdout;
    expect(once).not.toMatch(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i,
    );
    expect(once).not.toMatch(/\/tmp\/[^/\s"]|\/Users\/|\/home\/(?!u\b)/);
    expect(once).not.toMatch(
      /(?<!\w)(?:toolu|msg|call|ses|item)_[A-Za-z0-9]+\b(?!"\s*:)/,
    );
    const file = planted(name, once);
    const again = capture([file]);
    expect(again.stdout).toBe(once);
    expect(capture(["--check", file]).status).toBe(0);
    // A captured fixture is committed already sanitized; a hand-built one still has ids and paths to change.
    expect(capture(["--check", fixture(name)]).status).toBe(
      once === textOf(name) ? 0 : 1,
    );
  },
);

test("the claude-code fixture is normalized as the header says", () => {
  const ran = capture([fixture("claude-code.stream.jsonl")]);
  const [init] = ran.stdout.split("\n");
  expect(JSON.parse(init ?? "")).toMatchObject({
    cwd: "/home/u",
    session_id: FIRST,
  });
  expect(init).toContain('"path":"/home/u/.claude/plugins/synced/design"');
  // What is no path, id or key stays byte for byte: the plugin outside a temp directory, and the key's source.
  expect(init).toContain('"path":"/work/kit-9fq1"');
  expect(init).toContain('"apiKeySource":"none"');
  // The same id is the same placeholder wherever it stands, and each new id takes the next number.
  const tool = ran.stdout
    .split("\n")
    .map((line) => (line ? (JSON.parse(line) as Record<string, unknown>) : {}));
  const used = JSON.stringify(tool).match(/"id-\d{3}"/g) ?? [];
  expect(new Set(used).size).toBeGreaterThan(2);
  expect(ran.stdout).toContain(`"tool_use_id":"id-004"`);
});

test("the sanitizer has nothing to change in the synthetic Cursor worker stream", () => {
  const ran = capture(["--check", fixture("cursor.stream.jsonl")]);
  expect(ran.status, ran.stderr).toBe(0);
});

test("a file with nothing to change is printed as it is", () => {
  const text = `${lines({ type: "text", text: "hello", n: 1, path: "/home/u/x" })}\n`;
  const file = planted("clean.jsonl", text);
  expect(capture([file]).stdout).toBe(text);
  expect(capture(["--check", file]).status).toBe(0);
  const bare = planted("bare.jsonl", '{"a":1}');
  expect(capture([bare]).stdout).toBe('{"a":1}');
});
