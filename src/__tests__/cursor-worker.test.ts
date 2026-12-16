import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  afterEach,
  beforeEach,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import type { CursorFrame } from "../harnesses/cursor-stream.js";
import { parseCursor } from "../harnesses/cursor-stream.js";
import type { CursorRequest } from "../harnesses/cursor-worker.js";
import { runCursor } from "../harnesses/cursor-worker.js";
import { looksRateLimited } from "../harnesses/rate-limit.js";
import { tempDir } from "../scope.js";
import { fixture } from "../testing/sandbox.js";
import { lines } from "../testing/streams.js";

const KEY = "fixture-key";
const FAILED = "Cursor SDK worker failed";
const NOT_FINISHED = "Cursor SDK run did not finish successfully";
const THROTTLED = "Cursor SDK HTTP 429: rate limit reached";
const CONFIGURATION = "Cursor SDK configuration error";
const PERMISSION = "Cursor SDK permission denied";
const MODEL_UNAVAILABLE =
  "Cursor SDK model unavailable: choose an available model with --model or --judge-model";
const REQUEST: CursorRequest = {
  v: 1,
  model: "fixture-model",
  prompt: "--ping\nagain",
  turnIndex: 0,
  maxSteps: 3,
  mcpDir: null,
  sessionId: null,
  compact: false,
  noTools: false,
  projectRules: false,
};
let instances = 0;

beforeEach(() => {
  const root = tempDir("home-");
  onTestFinished(root.dispose);
  vi.stubEnv("HOME", root.dir);
  vi.stubEnv("USERPROFILE", root.dir);
  vi.stubEnv("CURSOR_CONFIG_DIR", path.join(root.dir, "config"));
  vi.stubEnv("TMPDIR", root.dir);
  const cwd = vi.spyOn(process, "cwd").mockReturnValue(root.dir);
  onTestFinished(() => {
    cwd.mockRestore();
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

/**
 * Runs one request with a fresh SDK module and a dummy credential.
 * @param request - The private request a parent would send to the worker.
 * @returns The wire frames and the state observed by the SDK stand-in.
 */
async function exercise(request: CursorRequest) {
  vi.stubEnv("CURSOR_API_KEY", KEY);
  const url = pathToFileURL(fixture("cursor-sdk.mjs"));
  url.searchParams.set("instance", String(++instances));
  const frames: CursorFrame[] = [];
  let sdk: unknown;
  await runCursor(request, frames.push.bind(frames), async () => {
    sdk = await import(url.href);
    return sdk;
  });
  const stdout = lines(...frames);
  return { sdk, stdout, parsed: parseCursor(stdout), frames };
}

test("the worker loads an optional peer without exposing the key", async () => {
  const { sdk, stdout, parsed } = await exercise(REQUEST);
  expect(sdk).toMatchObject({
    keySeenAtImport: undefined,
    keySeenByChild: "null",
    created: {
      apiKey: KEY,
      model: { id: REQUEST.model },
      tools: ["read", "edit", "delete", "grep", "glob", "ls", "shell", "task"],
      local: {
        cwd: process.cwd(),
        settingSources: ["user"],
        enableAgentRetries: false,
        subagentInherit: {},
        store: { rootDir: path.join(os.tmpdir(), "sessions") },
      },
    },
    sent: { prompt: REQUEST.prompt, limits: { maxSteps: 3 } },
    waitCount: 1,
    disposed: true,
    closeCount: 1,
  });
  expect(parsed).toMatchObject({
    finalText: "pong",
    sessionId: "fixture-agent",
    error: null,
    transcript: [{ text: "pong", turn: 1 }],
  });
  expect(stdout).not.toContain(KEY);
});

test.each([
  { prompt: "send-error", error: FAILED, waitCount: 0, disposed: true },
  { prompt: "wait-error", error: FAILED, waitCount: 1, disposed: true },
  {
    prompt: "rate-limit",
    error: THROTTLED,
    waitCount: 1,
    disposed: true,
  },
  { prompt: "dispose-error", error: FAILED, waitCount: 1, disposed: false },
  {
    prompt: "bad-delta",
    error: "invalid or incomplete Cursor SDK evidence",
    waitCount: 0,
    disposed: true,
  },
])(
  "the worker closes exactly once after $prompt",
  async ({ prompt, error, waitCount, disposed }) => {
    const { sdk, stdout, parsed, frames } = await exercise({
      ...REQUEST,
      prompt,
      maxSteps: null,
    });
    expect(sdk).toMatchObject({
      sent: { limits: undefined },
      closeCount: 1,
      disposed,
      waitCount,
    });
    expect(parsed.error).toBe(error);
    expect(frames.filter((frame) => frame.type === "end")).toHaveLength(1);
    expect(stdout).not.toContain(KEY);
  },
);

test("a step cap comes from the one terminal SDK result", async () => {
  const capped = { ...REQUEST, prompt: "limit-reached", maxSteps: 1 };
  const { sdk, parsed, stdout } = await exercise(capped);
  expect(sdk).toMatchObject({
    waitCount: 1,
    sent: { limits: { maxSteps: 1 } },
  });
  expect(parsed).toMatchObject({ hitMaxTurns: true, error: null });
  expect(stdout).not.toContain(KEY);
});

test.each([
  { status: 429, expected: THROTTLED },
  { status: 403, expected: PERMISSION },
  { status: 401, expected: PERMISSION },
  { status: 400, expected: CONFIGURATION },
  { status: 404, expected: CONFIGURATION },
  { status: 503, expected: FAILED },
  { status: 400, code: "BAD_MODEL_NAME", expected: MODEL_UNAVAILABLE },
  { status: 404, code: "MODEL_BLOCKED", expected: MODEL_UNAVAILABLE },
  { status: 429, code: "MODEL_BLOCKED", expected: MODEL_UNAVAILABLE },
])(
  "a thrown HTTP $status ($code) becomes a safe category",
  async ({ status, code, expected }) => {
    vi.stubEnv("CURSOR_API_KEY", KEY);
    const frames: CursorFrame[] = [];
    await runCursor(REQUEST, frames.push.bind(frames), () =>
      Promise.reject(Object.assign(new Error(KEY), { status, code })),
    );
    const error = parseCursor(lines(...frames)).error;
    expect(error).toBe(expected);
    expect(looksRateLimited(error ?? "")).toBe(expected === THROTTLED);
    expect(frames).toHaveLength(1);
    expect(lines(...frames)).not.toContain(KEY);
  },
);

test.each([
  { code: "resource_exhausted", error: THROTTLED },
  { code: "permission_denied", error: PERMISSION },
  { code: "invalid_argument", error: CONFIGURATION },
  { code: "RATE_LIMITED", error: THROTTLED },
  { code: "GENERIC_RATE_LIMIT_EXCEEDED", error: THROTTLED },
  { code: "API_KEY_RATE_LIMIT", error: THROTTLED },
  { code: "NOT_HIGH_ENOUGH_PERMISSIONS", error: PERMISSION },
  { code: "AUTH_TOKEN_EXPIRED", error: PERMISSION },
  { code: "BAD_MODEL_NAME", error: MODEL_UNAVAILABLE },
  { code: "MODEL_BLOCKED", error: MODEL_UNAVAILABLE },
  { code: "BAD_API_KEY", error: CONFIGURATION },
  { code: "TIMEOUT", error: NOT_FINISHED },
  { code: "RATE_LIMITED_OTHER", error: NOT_FINISHED },
  { code: "rate_limited", error: NOT_FINISHED },
])(
  "wait errors keep usage but discard details: $code",
  async ({ code, error }) => {
    const { stdout, parsed, frames } = await exercise({
      ...REQUEST,
      prompt: `terminal:${code}`,
    });
    expect(parsed).toMatchObject({
      error,
      sessionId: "fixture-agent",
      tokens: { input: 6, output: 1 },
      hitMaxTurns: false,
    });
    expect(looksRateLimited(parsed.error ?? "")).toBe(error === THROTTLED);
    expect(frames.filter((frame) => frame.type === "end")).toHaveLength(1);
    expect(stdout).not.toContain(KEY);
    expect(stdout).not.toContain(code);
  },
);

test.each([
  { model: "bad-model", error: CONFIGURATION },
  { model: "unauthorized", error: PERMISSION },
])(
  "agent creation errors use the SDK class for $model",
  async ({ model, error }) => {
    const { sdk, stdout, parsed, frames } = await exercise({
      ...REQUEST,
      model,
    });
    expect(parsed.error).toBe(error);
    expect(sdk).toMatchObject({ sent: undefined, closeCount: 0 });
    expect(frames).toHaveLength(1);
    expect(stdout).not.toContain(KEY);
  },
);

test.each([
  null,
  {},
  { Agent: {}, JsonlLocalAgentStore: Object },
  { Agent: { create: "not callable" }, JsonlLocalAgentStore: Object },
  { Agent: { create: (): undefined => undefined } },
  {
    Agent: { create: (): undefined => undefined },
    JsonlLocalAgentStore: Object,
  },
  {
    Agent: { create: (): undefined => undefined, resume: false },
    JsonlLocalAgentStore: Object,
  },
])("the worker rejects an unavailable SDK surface: %j", async (sdk) => {
  vi.stubEnv("CURSOR_API_KEY", KEY);
  const frames: CursorFrame[] = [];
  await runCursor(REQUEST, frames.push.bind(frames), () =>
    Promise.resolve(sdk),
  );
  expect(parseCursor(lines(...frames)).error).toMatch(/unavailable/i);
});

test.each([
  { request: { ...REQUEST, model: "  " }, key: KEY, tmp: os.tmpdir() },
  { request: REQUEST, key: undefined, tmp: os.tmpdir() },
  { request: REQUEST, key: " ", tmp: os.tmpdir() },
  { request: REQUEST, key: KEY, tmp: undefined },
  { request: REQUEST, key: KEY, tmp: "relative" },
  { request: REQUEST, key: KEY, tmp: fixture("cursor-sdk.mjs") },
  { request: REQUEST, key: KEY, tmp: path.join(os.tmpdir(), "absent") },
])(
  "invalid setup is rejected before loading the SDK: %j",
  async ({ request, key, tmp }) => {
    vi.stubEnv("CURSOR_API_KEY", key);
    vi.stubEnv("TMPDIR", tmp);
    const load = vi.fn().mockResolvedValue(null);
    const frames: CursorFrame[] = [];
    await runCursor(request, frames.push.bind(frames), load);
    expect(load).not.toHaveBeenCalled();
    expect(parseCursor(lines(...frames)).error).toContain("Cursor SDK");
    expect(frames).toHaveLength(1);
  },
);

test.each([
  null,
  { ...REQUEST, v: 2 },
  { ...REQUEST, model: undefined },
  { ...REQUEST, prompt: undefined },
  { ...REQUEST, turnIndex: -1 },
  { ...REQUEST, turnIndex: "0" },
  { ...REQUEST, maxSteps: 0 },
  { ...REQUEST, maxSteps: 1.5 },
  { ...REQUEST, maxSteps: undefined },
  { ...REQUEST, mcpDir: undefined },
  { ...REQUEST, mcpDir: "relative" },
  { ...REQUEST, mcpDir: false },
  { ...REQUEST, sessionId: undefined },
  { ...REQUEST, sessionId: 0 },
  { ...REQUEST, compact: undefined },
  { ...REQUEST, compact: "true" },
])("untrusted request is rejected: %j", async (request) => {
  vi.stubEnv("CURSOR_API_KEY", KEY);
  const load = vi.fn().mockResolvedValue(null);
  const frames: CursorFrame[] = [];
  await runCursor(request, frames.push.bind(frames), load);
  expect(load).not.toHaveBeenCalled();
  expect(parseCursor(lines(...frames)).error).toBe(
    "invalid Cursor SDK request",
  );
  expect(frames).toHaveLength(1);
});

test.each([
  { ...REQUEST, sessionId: "bc-cloud" },
  { ...REQUEST, sessionId: "bc-cloud", compact: true },
  { ...REQUEST, sessionId: " " },
  { ...REQUEST, compact: true },
])(
  "the worker rejects a non-local session before loading the SDK",
  async (request) => {
    vi.stubEnv("CURSOR_API_KEY", KEY);
    const load = vi.fn().mockResolvedValue(null);
    const frames: CursorFrame[] = [];
    await runCursor(request, frames.push.bind(frames), load);
    expect(load).not.toHaveBeenCalled();
    const parsed = parseCursor(lines(...frames));
    expect(parsed.error).toMatch(/expected a local session id/);
    expect(parsed).toMatchObject({ sessionId: null, transcript: [] });
  },
);
