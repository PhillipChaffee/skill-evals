import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect, onTestFinished, test, vi } from "vitest";
import { evaluate } from "../evaluate.js";
import * as runtime from "../harnesses/cursor-runtime.js";
import cursor from "../harnesses/cursor.js";
import { findBin, selectHarnesses } from "../harnesses/index.js";
import { supportsCursor } from "../testing/packed-cursor.js";
import { asProcess, sandbox } from "../testing/sandbox.js";
import { SUMMARY } from "../testing/suite.js";

const peer = { url: "file:///unused/sdk/index.mjs", version: "1.6.0" };
const MODEL = ["--model", "m"];
const KEY = "fixture-key";

test.skipIf(!supportsCursor)(
  "SDK detection verifies the owning manifest without running the entry",
  () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "peer-"));
    onTestFinished(() => {
      fs.rmSync(root, { recursive: true, force: true });
    });
    const dir = path.join(root, "dist/esm");
    fs.mkdirSync(dir, { recursive: true });
    const entry = path.join(dir, "index.js");
    const url = pathToFileURL(entry).href;
    const resolve = () => url;
    expect(runtime.cursorRuntime(() => pathToFileURL(dir).href)).toBeNull();
    expect(runtime.cursorRuntime(resolve)).toBeNull();

    fs.writeFileSync(
      entry,
      "throw new Error('SDK import during detection');\n",
    );
    const manifest = path.join(root, "package.json");
    fs.writeFileSync(
      manifest,
      JSON.stringify({ name: "unrelated", version: "1.6.0" }),
    );
    expect(runtime.cursorRuntime(resolve)).toBeNull();
    fs.writeFileSync(
      manifest,
      JSON.stringify({ name: "@cursor/sdk", version: "1.5.0" }),
    );
    expect(runtime.cursorRuntime(resolve)).toBeNull();
    fs.writeFileSync(
      manifest,
      JSON.stringify({ name: "@cursor/sdk", version: "1.6.0" }),
    );
    expect(runtime.cursorRuntime(resolve)).toEqual({ url, version: "1.6.0" });
    fs.writeFileSync(path.join(dir, "package.json"), "{bad-manifest");
    expect(runtime.cursorRuntime(resolve)).toBeNull();
  },
);

test.each(["21.99.0", "22.12.0"])(
  "Node %s cannot use the optional SDK",
  (node) => {
    const previous = process.versions.node;
    Object.defineProperty(process.versions, "node", { value: node });
    onTestFinished(() => {
      Object.defineProperty(process.versions, "node", { value: previous });
    });
    const resolve = vi.fn<() => string>();
    expect(runtime.cursorRuntime(resolve)).toBeNull();
    expect(resolve).not.toHaveBeenCalled();
  },
);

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
      { CURSOR_API_KEY: KEY, SKILL_EVALS_BIN_CURSOR: box.pi },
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
      { CURSOR_API_KEY: KEY, SKILL_EVALS_BIN_CURSOR: box.pi },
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

test("missing Cursor actor model fails before interactive approval", async () => {
  const box = sandbox();
  box.write("greet/evals/trigger/prompt.md", "say hello");
  box.write("greet/evals/trigger/case.json", { checks: [SUMMARY] });
  const resolved = vi.spyOn(runtime, "cursorRuntime").mockReturnValue(peer);
  onTestFinished(() => {
    resolved.mockRestore();
  });
  const approve = vi.fn().mockResolvedValue(undefined);
  await expect(
    asProcess(
      {
        cwd: box.root,
        env: {
          ...box.env,
          CURSOR_API_KEY: KEY,
          SKILL_EVALS_BIN_CURSOR: box.pi,
        },
      },
      () =>
        evaluate({
          cwd: box.root,
          harness: "cursor",
          subjects: ["none"],
          outDir: path.join(box.root, "out"),
          approve,
        }),
    ),
  ).rejects.toThrow(/Cursor SDK needs an explicit model/);
  expect(approve).not.toHaveBeenCalled();
});
