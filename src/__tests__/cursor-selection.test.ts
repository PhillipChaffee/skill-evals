import fs from "node:fs";
import { expect, onTestFinished, test, vi } from "vitest";
import * as runtime from "../harnesses/cursor-runtime.js";
import cursor from "../harnesses/cursor.js";
import { findBin, selectHarnesses } from "../harnesses/index.js";
import { sandbox } from "../testing/sandbox.js";
import { SUMMARY } from "../testing/suite.js";

const peer = { url: "file:///unused/sdk/index.mjs", version: "1.6.0" };
const MODEL = ["--model", "m"];

test("the Cursor override selects Node only when the adjacent SDK is available", () => {
  const resolved = vi.spyOn(runtime, "cursorRuntime").mockReturnValue(null);
  onTestFinished(() => {
    resolved.mockRestore();
  });
  const env = { PATH: "", SKILL_EVALS_BIN_CURSOR: process.execPath };
  expect(findBin(cursor, env)).toBeNull();
  expect(() => selectHarnesses("cursor", env)).toThrow(
    /@cursor\/sdk@1\.6\.0.*Node >=22\.13/,
  );
  resolved.mockReturnValue(peer);
  expect(findBin(cursor, { PATH: "" })).toBe(process.execPath);
  expect(findBin(cursor, env)).toBe(process.execPath);
  expect(
    findBin(cursor, { ...env, SKILL_EVALS_BIN_CURSOR: "/absent/node" }),
  ).toBeNull();
});

test.each([
  { subject: "none", flags: [], error: /explicit model|--model/ },
  { subject: "kit", flags: MODEL, error: /plugin subject/ },
  { subject: "none", flags: [...MODEL, "--isolated"], error: /--isolated/ },
  {
    subject: "none",
    flags: [...MODEL, "--max-cost", "1"],
    error: /cursor does not/,
  },
])(
  "Cursor refuses $subject $flags before launching",
  async ({ subject, flags, error }) => {
    const box = sandbox();
    box.write("greet/evals/trigger/prompt.md", "say hello");
    box.write("greet/evals/trigger/case.json", { checks: [SUMMARY] });
    box.write("kit/.claude-plugin/plugin.json", { name: "kit" });
    const resolved = vi.spyOn(runtime, "cursorRuntime").mockReturnValue(peer);
    onTestFinished(() => {
      resolved.mockRestore();
    });
    const { status, stderr } = await box.cli(
      [
        "score",
        "--subject",
        subject,
        "--harness",
        "cursor",
        "--reps",
        "1",
        ...flags,
      ],
      { CURSOR_API_KEY: "fixture-key", SKILL_EVALS_BIN_CURSOR: box.pi },
    );
    expect(status, stderr).toBe(2);
    expect(stderr).toMatch(error);
    expect(fs.existsSync(box.started)).toBe(false);
    expect(fs.existsSync(box.versions)).toBe(false);
  },
);

test.each([
  { subject: "none", flags: [], error: /explicit model/ },
  { subject: "kit", flags: MODEL, error: /plugin subject/ },
])(
  "check keeps the Cursor refusal row-local for $subject",
  async ({ subject, flags, error }) => {
    const box = sandbox();
    box.write("kit/.claude-plugin/plugin.json", { name: "kit" });
    const resolved = vi.spyOn(runtime, "cursorRuntime").mockReturnValue(peer);
    onTestFinished(() => {
      resolved.mockRestore();
    });
    const result = await box.cli(
      [
        "check",
        "--harness",
        "cursor,claude-code",
        "--subject",
        subject,
        "--json",
        ...flags,
      ],
      { CURSOR_API_KEY: "fixture-key", SKILL_EVALS_BIN_CURSOR: box.pi },
    );
    expect(result.status, result.stderr).toBe(1);
    const [rejected, next] = JSON.parse(result.stdout) as unknown[];
    expect(rejected).toMatchObject({
      harness: "cursor",
      installed: true,
      ran: false,
    });
    expect((rejected as { error: string }).error).toMatch(error);
    expect(next).toMatchObject({
      harness: "claude-code",
      installed: true,
      ran: true,
    });
  },
);
