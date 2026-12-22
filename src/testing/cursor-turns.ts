import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { onTestFinished, vi } from "vitest";
import { evaluate, type EvaluateOptions } from "../evaluate.js";
import * as runtime from "../harnesses/cursor/runtime.js";
import { parseCursor, type CursorFrame } from "../harnesses/cursor/stream.js";
import type {
  CompactRequest,
  CursorRequest,
  PromptRequest,
} from "../harnesses/cursor/protocol.js";
import { runCursor } from "../harnesses/cursor/worker.js";
import cursor from "../harnesses/cursor/index.js";
import { tempDir } from "../scope.js";
import { asProcess, fixture, sandbox, type Sandbox } from "./sandbox.js";
import { lines } from "./streams.js";
import { planted } from "./turns-run.js";

export const KEY = "dummy-cursor-attempt-credential";
export const MODEL = "session-model";
export const CASE = "cases/evals/talk";
const PEER = "node_modules/@cursor/sdk";

let cachedCompileDir: string | null = null;

/**
 * Compiles the worker once per test process into a read-only template directory reused across worker builds.
 * @returns Path to the compiled ESM directory.
 */
function compiledWorkerDir(): string {
  if (cachedCompileDir !== null && fs.existsSync(cachedCompileDir))
    return cachedCompileDir;
  const compiled = tempDir("tmp-");
  const root = path.resolve(import.meta.dirname, "../..");
  execFileSync(process.execPath, [
    path.join(root, "node_modules/typescript/bin/tsc"),
    "-p",
    path.join(root, "tsconfig.build.json"),
    "--outDir",
    compiled.dir,
  ]);
  fs.writeFileSync(
    path.join(compiled.dir, "package.json"),
    '{"type":"module"}',
  );
  cachedCompileDir = compiled.dir;
  process.once("exit", compiled.dispose);
  return compiled.dir;
}

/**
 * Compiles the actual worker once and copies it beside an isolated fixture peer for child processes.
 * @returns The build directory and its cleanup, isolated from package tests.
 */
export function buildCursorWorker() {
  const build = tempDir("tmp-");
  try {
    fs.cpSync(compiledWorkerDir(), build.dir, { recursive: true });
    const peer = path.join(build.dir, PEER);
    fs.cpSync(fixture("cursor-sdk"), peer, { recursive: true });
    fs.writeFileSync(
      path.join(peer, "package.json"),
      '{"name":"@cursor/sdk","version":"1.6.0","exports":"./index.mjs"}',
    );
    return build;
  } catch (error) {
    build.dispose();
    throw error;
  }
}

type Action = {
  action: string;
  id: string;
  pid: number;
  prompt?: string;
  answer?: string;
  model: string;
};

/**
 * Redirects the test runner to its compiled worker without overriding options or parsing.
 * @param dir - The shared build directory with a copy of the fixture peer.
 * @returns A reader for the fixture's receipts for this test.
 */
function redirectWorker(dir: string): () => Action[] {
  const peer = path.join(dir, PEER);
  const actionsFile = path.join(peer, "actions.jsonl");
  fs.rmSync(actionsFile, { force: true });
  const probe = vi.spyOn(runtime, "cursorRuntime").mockReturnValue({
    url: pathToFileURL(path.join(peer, "index.mjs")).href,
    version: "1.6.0",
  });
  const invocation = cursor.invocation.bind(cursor);
  const redirect = vi
    .spyOn(cursor, "invocation")
    .mockImplementation((input) => ({
      ...invocation(input),
      args: [path.join(dir, "harnesses/cursor/worker.js")],
    }));
  onTestFinished(() => {
    probe.mockRestore();
    redirect.mockRestore();
  });
  return () =>
    fs.existsSync(actionsFile)
      ? fs
          .readFileSync(actionsFile, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as Action)
      : [];
}

type WorkerInput =
  | (Partial<Omit<PromptRequest, "v" | "mode">> & { mode?: "prompt" })
  | ({ mode: "compact"; sessionId: string } & Partial<
      Pick<CompactRequest, "model">
    >);

/**
 * Exercises the wire entry in-process so coverage sees the stream and store branches.
 * @param dir - The isolated build with the test peer and its receipts.
 * @param box - The attempt's workspace and temp root.
 * @param request - Fields that differ from a fresh prompt request, or a compact request.
 * @returns The worker's normalized private wire.
 */
async function workerRequest(dir: string, box: Sandbox, request: WorkerInput) {
  const peer = pathToFileURL(path.join(dir, PEER, "index.mjs"));
  const wire: CursorRequest =
    request.mode === "compact"
      ? {
          v: 1,
          mode: "compact",
          model: request.model ?? MODEL,
          sessionId: request.sessionId,
        }
      : {
          v: 1,
          mode: "prompt",
          model: request.model ?? MODEL,
          prompt: request.prompt ?? "",
          turnIndex: request.turnIndex ?? 0,
          maxSteps: request.maxSteps ?? null,
          mcpDir: request.mcpDir ?? null,
          sessionId: request.sessionId ?? null,
          projectRules: request.projectRules ?? false,
        };
  const { value } = await asProcess(
    {
      env: { ...box.env, TMPDIR: box.root, CURSOR_API_KEY: KEY },
      cwd: box.root,
    },
    async () => {
      const frames: CursorFrame[] = [];
      await runCursor(
        wire,
        frames.push.bind(frames),
        () => import(peer.href) as Promise<unknown>,
      );
      return parseCursor(lines(...frames));
    },
  );
  return value;
}

/**
 * Runs the source runner against the actual compiled worker and the offline peer.
 * @param dir - The build directory with the fixture peer.
 * @returns A case builder plus the CLI/API and process receipts.
 */
export function cursorRig(dir: string) {
  const box = sandbox();
  const out = path.join(box.root, "results");
  const cases = path.join(box.root, "cases/evals");
  const actions = redirectWorker(dir);
  const env = { CURSOR_API_KEY: KEY };
  const score = (...flags: string[]) =>
    box.cli(
      [
        "score",
        "--subject",
        "none",
        "--harness",
        "cursor",
        "--model",
        MODEL,
        "--reps",
        "1",
        "--cases",
        cases,
        "--out",
        out,
        ...flags,
      ],
      env,
    );
  const run = (options: Partial<EvaluateOptions>) =>
    asProcess({ env: { ...box.env, ...env }, cwd: box.root }, () =>
      evaluate({
        subjects: ["none"],
        harness: "cursor",
        model: MODEL,
        reps: 1,
        cases,
        outDir: out,
        ...options,
      }),
    );
  return {
    box,
    out,
    score,
    run,
    actions,
    worker: (request: WorkerInput) => workerRequest(dir, box, request),
  };
}

/**
 * Configures prompt files and optionally a tracker served by real staged stdio.
 * @param kit - The isolated project and runner.
 * @param turns - The case's user turns and lifecycle events.
 * @param options - The prompt files and scripted replies for this case.
 * @param options.prompts - The prompt filenames and text.
 * @param options.tracker - When present, stages the tracker with these replies.
 */
export function plantCursorTurns(
  kit: ReturnType<typeof cursorRig>,
  turns: unknown[],
  { prompts, tracker }: { prompts: Record<string, string>; tracker?: string[] },
): void {
  planted(
    kit.box,
    turns,
    tracker === undefined
      ? {}
      : {
          mcp: ["./mcp/tracker"],
          mcpResponses: {
            "tracker.get_issue": tracker.map((text) => ({ text })),
          },
        },
  );
  for (const [file, text] of Object.entries(prompts))
    kit.box.write(`${CASE}/${file}`, text);
  kit.box.write(`${CASE}/workspace/one.txt`, "IRIS-451");
  if (tracker !== undefined)
    kit.box.write(`${CASE}/mcp/tracker/get_issue.json`, {
      description: "Get the issue",
      inputSchema: {},
    });
}
