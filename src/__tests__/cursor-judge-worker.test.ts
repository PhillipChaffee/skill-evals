import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test, vi } from "vitest";
import cursor from "../harnesses/cursor/index.js";
import type { CursorFrame } from "../harnesses/cursor/stream.js";
import { parseCursor } from "../harnesses/cursor/stream.js";
import type { JudgeRequest } from "../harnesses/cursor/protocol.js";
import { runCursor } from "../harnesses/cursor/worker.js";
import { asProcess, fixture, sandbox } from "../testing/sandbox.js";
import { lines } from "../testing/streams.js";

const REQUEST: JudgeRequest = {
  v: 1,
  mode: "judge",
  model: "fixture-judge-pass",
  prompt: "Grade this.",
};
const TOOL_ACTIVITY = "reported tool activity";
const NO_RESULT = "returned no usable result";
const SECOND_STEP = "started a second step";
const KEY = "fixture-key";
const THROTTLED = "Cursor SDK HTTP 429: rate limit reached";
const PERMISSION = "Cursor SDK permission denied";
const CONFIGURATION = "Cursor SDK configuration error";
const MODEL_UNAVAILABLE =
  "Cursor SDK model unavailable: choose an available model with --model or --judge-model";

/**
 * Runs the tool-free request inside a private fixture directory.
 * @param request - The private request from the parent, valid or malformed.
 * @param loadPeer - Optional stand-in for an SDK loader that rejects.
 * @returns The worker output and whether it reached the offline SDK.
 */
async function exercise(request: unknown, loadPeer?: () => Promise<unknown>) {
  const box = sandbox();
  const peerDir = path.join(box.root, "cursor-sdk");
  fs.cpSync(fixture("cursor-sdk"), peerDir, { recursive: true });
  const peer = path.join(peerDir, "index.mjs");
  const load = vi.fn(
    loadPeer ?? (() => import(pathToFileURL(peer).href) as Promise<unknown>),
  );
  const frames: CursorFrame[] = [];
  await asProcess(
    {
      env: {
        ...box.env,
        CURSOR_API_KEY: KEY,
        CURSOR_CONFIG_DIR: box.root,
        TMPDIR: box.root,
      },
      cwd: box.root,
    },
    () => runCursor(request, frames.push.bind(frames), load),
  );
  expect(frames.filter((frame) => frame.type === "end")).toHaveLength(1);
  const stdout = lines(...frames);
  return { parsed: parseCursor(stdout), load, root: peerDir, stdout, frames };
}

test.each([
  { status: 429, expected: THROTTLED },
  { status: 403, expected: PERMISSION },
  { status: 401, expected: PERMISSION },
  { status: 400, expected: CONFIGURATION },
  { status: 404, expected: CONFIGURATION },
  { status: 503, expected: "Cursor SDK worker failed" },
  { status: 400, code: "BAD_MODEL_NAME", expected: MODEL_UNAVAILABLE },
  { status: 404, code: "MODEL_BLOCKED", expected: MODEL_UNAVAILABLE },
  { status: 429, code: "MODEL_BLOCKED", expected: MODEL_UNAVAILABLE },
])(
  "a thrown HTTP $status ($code) becomes a safe judge error",
  async ({ status, code, expected }) => {
    const { parsed, frames, stdout } = await exercise(REQUEST, () =>
      Promise.reject(Object.assign(new Error(KEY), { status, code })),
    );
    expect(parsed.error).toBe(expected);
    expect(cursor.isRateLimit?.(parsed.error ?? "")).toBe(
      expected === THROTTLED,
    );
    expect(frames).toHaveLength(1);
    expect(stdout).not.toContain(KEY);
  },
);

test.each(["pass", "replayed-model-call", "no-model-call"])(
  "the tool-free worker caps a valid vote at one step: %s",
  async (mode) => {
    const { parsed, root } = await exercise({
      ...REQUEST,
      model: `fixture-judge-${mode}`,
    });
    expect(parsed).toMatchObject({
      error: null,
      finalText: '{"reason":"2 + 2 = 4.","verdict":"pass"}',
      toolCalls: [],
      tokens: { input: 6, output: 1 },
    });
    const action = JSON.parse(
      fs.readFileSync(path.join(root, "actions.jsonl"), "utf8"),
    ) as unknown;
    expect(action).toMatchObject({
      options: { tools: [], local: { settingSources: [] } },
      send: { limits: { maxSteps: 1 }, toolCalls: [] },
    });
  },
);

test("the judge's model-call limit does not apply to a normal actor", async () => {
  const { parsed } = await exercise({
    v: 1,
    mode: "prompt",
    model: "fixture-judge-extra-model-call",
    prompt: "Grade this.",
    turnIndex: 0,
    maxSteps: 3,
    mcpDir: null,
    sessionId: null,
    projectRules: false,
  });
  expect(parsed).toMatchObject({
    error: null,
    finalText: '{"reason":"2 + 2 = 4.","verdict":"pass"}',
  });
});

test.each([
  ["tool", TOOL_ACTIVITY],
  ["partial", TOOL_ACTIVITY],
  ["request", TOOL_ACTIVITY],
  ["extra-step", SECOND_STEP],
  ["repeated-step", SECOND_STEP],
  ["extra-model-call", "completed a second model call"],
  ["bad-model-call", "invalid or incomplete Cursor SDK evidence"],
  ["limit", "reached its step limit"],
  ["empty", NO_RESULT],
  ["no-step", NO_RESULT],
])(
  "the tool-free worker rejects flawed judge evidence: %s",
  async (mode, failure) => {
    const { parsed } = await exercise({
      ...REQUEST,
      model: `fixture-judge-${mode}`,
    });
    expect(parsed).toMatchObject({
      finalText: "",
      toolCalls: [],
      hitMaxTurns: false,
    });
    expect(parsed.error).toContain(failure);
  },
);

test.each([
  { mode: undefined },
  { mode: "judge", maxSteps: 3 },
  { sessionId: "old-agent" },
  { mcpDir: "/staged" },
  { turnIndex: 1 },
  { compact: true },
  { projectRules: true },
  { noTools: true },
])(
  "the judge rejects a contradictory request before loading the SDK: %j",
  async (change) => {
    const { parsed, load } = await exercise({ ...REQUEST, ...change });
    expect(load).not.toHaveBeenCalled();
    expect(parsed.error).toBe("invalid Cursor SDK request");
  },
);

test("non-constructable SDK error exports never throw uncaught and rate-limit check is anchored", async () => {
  const { parsed } = await exercise(REQUEST, () =>
    Promise.resolve({
      Agent: {
        create: () => Promise.reject(new Error("boom")),
        resume: () => Promise.reject(new Error("boom")),
      },
      JsonlLocalAgentStore: function Store() {
        return { agents: { get: () => Promise.resolve(null) } };
      },
      RateLimitError: () => undefined,
    }),
  );
  expect(parsed.error).toBe("Cursor SDK worker failed");
  expect(cursor.isRateLimit?.(THROTTLED)).toBe(true);
  expect(cursor.isRateLimit?.(`turn 1: ${THROTTLED}`)).toBe(true);
  expect(
    cursor.isRateLimit?.("could not prepare the run: script printed http 429"),
  ).toBe(false);
});
