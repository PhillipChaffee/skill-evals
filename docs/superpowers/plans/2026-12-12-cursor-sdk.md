# Local Cursor SDK Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Run existing skill-versus-`none` comparisons, including cases with local mock MCP servers, through `--harness cursor` without installing `cursor-agent`.

**Architecture:** Keep the existing `Harness` and one subprocess per sent turn. A private Node worker reads one request from stdin, runs the local SDK and emits a small JSONL stream for the existing transcript and scoring code. The staged mock server independently confirms discovery and calls, including when the agent should make no calls.

**Tech Stack:** Strict TypeScript, Node.js ESM, optional `@cursor/sdk` 1.6.0, the repository's stdio mock server and Vitest.

**Spec:** [Local Cursor SDK support for skill-evals](../specs/2026-12-12-cursor-sdk.md). Read it before starting. Paths and line ranges below refer to the repository root at `81b44a1`.

## Global Constraints

- Keep the package's Node.js `>=22` floor and macOS/Linux support. Cursor requires Node.js `>=22.13` and the optional peer `@cursor/sdk` `1.6.0`.
- Resolve the SDK beside the installed runner, never from case files. No SDK download at run time, no required runtime dependency for other harnesses and no vendor code in the tarball.
- Use `CURSOR_API_KEY` and an explicit model ID. No automatic credential fallback, model substitution, model-list preflight or extra account permissions.
- Use the ordinary filesystem for skills. Each attempt has a fresh home, workspace, temporary directory and session store. Never put credentials or private reasoning in the event stream, fixtures or archives.
- Keep the current process boundary, OS sandbox, timeout, retry, approval, blinding and case applicability policies. Do not bypass them to make a probe pass.
- A missing observation is unknown, not an empty list, zero cost or evidence of absence. Only declare a capability after a fixture test proves it.
- No live inference in default tests or CI. Use a configured key only for the explicit release checks.

## Review Focus

1. A read of an existing `SKILL.md` can complete with a nested error. The failed attempt must not earn activation credit (Tasks 1 and 2).
2. A machine with Node or the old CLI but no SDK must not select Cursor. An old CLI result or judge vote must not satisfy a new SDK run (Tasks 3, 4 and 8).
3. An unused mock that failed to start must invalidate the run. A prior turn's handshake cannot rescue it (Tasks 5–7).
4. Two simultaneous runs can reuse a tool ID or a server name. They must not share replies, conversation state or tool attribution (Tasks 6 and 7).
5. A case, mock or judge input may ask for a local action. The SDK key must not reach tools, a judge must not act, and an isolated run must not silently start without proof (Tasks 3, 6 and 8).

---

## File map

This is one adapter change. The first useful comparison lands at Task 4. The original mock use case works at Task 6. The remaining tasks add verified behavior and qualify the packaged runner.

| Boundary               | Files and responsibility                                                                                                                                                                                                         |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Load evidence          | `src/skill-events.ts` uses the failure indexes that `src/run.ts:168-187` already supplies.                                                                                                                                       |
| SDK translation        | New `src/harnesses/cursor-stream.ts` owns the wire format, text boundaries and pairing. New `src/harnesses/cursor-tools.ts` decodes tool payloads.                                                                               |
| Launch                 | New `src/harnesses/cursor-runtime.ts` resolves the optional install. New `src/harnesses/cursor-worker.ts` owns the SDK handle. `src/harnesses/cursor.ts` is the sole public Cursor adapter.                                      |
| Selection and identity | `src/harnesses/index.ts`, `src/prepare.ts`, `src/probe.ts`, `src/commands/list.ts`, `src/meta.ts`, `src/run-key.ts`, `src/input-hash.ts`, `src/rejudge-plan.ts` and `src/score-checks.ts` distinguish this runtime from the CLI. |
| Mock trust             | `src/mcp/{mock-server,journal,stage}.ts` attest readiness and verify playback. New `src/mcp/stdio.ts` shares the config writer. New `src/harnesses/cursor-mcp.ts` binds only staged tools.                                       |
| Turns, judge and rules | `src/session.ts` joins evidence. Existing `src/turns.ts` and `src/startup.ts` own lifecycle and judgment. New `src/harnesses/cursor-rules.ts` maps rules. `src/workspace.ts` takes the seed after installation.                  |
| Proof                  | `src/cursor-*.test.ts`, `src/package.test.ts` and `test/fixtures/` exercise deterministic contracts. `test/real/`, `examples/cases/mcp-mocks/` and a new `test/cursor/` kit exercise the released path.                          |

## Working agreements

Run commands from the checkout root in Bash. Start with `npm ci && npm run build`. Test snippets show the decisive assertions. Use `sandbox` and `readResults` from `src/testing/sandbox.ts`, `lines` from `src/testing/streams.ts`, `loadCases` from `src/cases.ts` and `checkScore` from `src/checks/index.ts`.

Whenever a task changes a declaration or public type, run `npm run docs:reference` before its green check. Review and stage only generated pages that changed, including `docs/src/content/docs/{agents/harnesses,concepts/capabilities,concepts/transcript,reference/api}.md`. Do not edit snapshots by hand. Each commit below includes its named production, test and generated files only.

## Implementation tasks

### Task 1: Require a real read for skill credit

**Files:** Modify `src/skill-events.ts:57-63,304-341`. Test `src/skill-events.test.ts:17-52,74-89`.

**Interfaces:** Consumes `SkillPaths.failed?: ReadonlySet<number>`. Produces the existing `skillEvents(calls: ToolCall[], subject: SkillSubject, paths: SkillPaths): SkillEvent[]` with corrected `read` semantics.

- [ ] **Write the failing test.** Use the existing `world()` with a real file. The second read must keep its original position.

  ```ts
  test("only a successful retry loads an existing skill", () => {
    const { foo, home, workspace } = world();
    const file = path.join(foo, SKILL_MD);
    const seen = skillEvents(
      [read(file), read(file)],
      { skillDirs: { foo } },
      {
        home,
        workspace,
        pathOf: () => file,
        failed: new Set([0]),
      },
    );
    expect(seen).toMatchObject([
      { index: 1, via: "file_read", resolved: true },
    ]);
  });
  ```

- [ ] **Run red:** `npx vitest run src/skill-events.test.ts --coverage.enabled=false`. Expect two loads instead of one.
- [ ] **Implement:** In `skillEvents`, skip a `read` whose `call.index ?? position` belongs to `paths.failed` before resolving its path. Keep the failed tool call in the transcript. Do not change the shell parser, failed skill-tool events, unreported outcomes or the legacy `--lenient` rule.
- [ ] **Run green:** `npx vitest run src/skill-events.test.ts src/skills.test.ts src/adapter-skills.test.ts --coverage.enabled=false`. Expect the retry and all existing load mechanisms to pass.
- [ ] **Commit:** `git add src/skill-events.ts src/skill-events.test.ts && git commit -m "fix: exclude failed file reads from skill loads"`.

### Task 2: Translate SDK evidence once

**Files:** Create `src/harnesses/cursor-stream.ts`, `src/harnesses/cursor-tools.ts` and `src/cursor-stream.test.ts`. Reuse `src/transcript.ts:50-155,232-285`, `src/harnesses/shared.ts:23-149` and `src/turn-watch.ts:25-61`.

**Interfaces:** Consumes the 1.6.0 `onDelta({update})` payload and `run.wait()` result as `unknown` at the boundary. Produces these private types and functions:

```ts
type CursorFrame =
  | { v: 1; type: "step"; step: number }
  | { v: 1; type: "event"; event: EventInput }
  | {
      v: 1;
      type: "end";
      sessionId: string | null;
      finalText: string;
      tokens: Tokens | null;
      error: string | null;
      hitMaxTurns: boolean;
    };
type Emit = (frame: CursorFrame) => void;
type Capture = {
  update(delta: unknown): void;
  finish(result: unknown, agentId: string): void;
};
```

`captureCursor(turnIndex: number, maxSteps: number | null, emit: Emit): Capture`, `parseCursor(stdout: string): Parsed` and `countCursorTurns(line: unknown, state: TurnState): void` live in `cursor-stream.ts`. `cursorTool(delta: unknown, callId: string, turn: number): EventInput` lives in `cursor-tools.ts`.

- [ ] **Write failing tests.** Feed `captureCursor(0, null, emit)` three `step-started` IDs. In step 0 start `left` and `right` reads and finish in reverse, returning each name as content. In step 1 emit `D1_` and `CHECKPOINT`, then complete `third` successfully and `missing` with `result.status: "error"`. In step 2 emit `D1_DONE` and finish with the same answer. Use `inputTokens: 5396`, `outputTokens: 109`, `cacheReadTokens: 3265`, `cacheWriteTokens: 0`. Parse `lines(...frames)`.

  ```ts
  // "committed calls keep start order and intermediate text"
  expect(parsed.toolCalls.map((c) => c.turn)).toEqual([1, 1, 2, 2]);
  expect(resultsByCall(parsed.transcript).get(0)?.output).toBe("left");
  expect([...failedCalls(parsed.transcript)]).toEqual([3]);
  expect(
    parsed.transcript.filter((e) => e.type === "text").map((e) => e.text),
  ).toEqual(["D1_CHECKPOINT", "D1_DONE"]);
  expect(parsed.toolCalls).toEqual(callsOf(parsed.transcript));
  expect(parsed.tokens).toEqual({ input: 5396, output: 109 });
  expect(parsed.loaded).toEqual(NOT_REPORTED);
  ```

- [ ] **Add negative controls.** In `one parent step is not four turns`, assert `expect(watch.turns()).toBe(3)` after feeding split JSON lines, duplicate step starts, partial arguments and nested task updates to `turnWatch({countTurns: countCursorTurns}, undefined)`. In `a truncated stream is not success`, assert `expect(parseCursor("").unfinished).toBe(true)` and a non-null error for duplicate terminals, invalid frames and unmatched completed calls.
- [ ] **Test the stop reason.** In `one read followed by the step cap`, finish a single-step capture with `status: "error"` and `error.code: "run_limit_reached"`. Assert `expect(parsed).toMatchObject({ hitMaxTurns: true, error: null, finalText: "" })` with the read and partial usage intact. With no configured cap, expect an error instead. For a missing read completion, assert a timeout marked `onTimeout: "score"` cannot earn credit for that read.
- [ ] **Run red:** `npx vitest run src/cursor-stream.test.ts --coverage.enabled=false`. Expect missing translation modules.
- [ ] **Implement `cursorTool`.** Use `tool-call-started` and `tool-call-completed`, not speculative `partial-tool-call`. Preserve read `args.path` and `result.value.content`. Map edit/delete to `edit`, shell to `shell`, grep/glob/ls to `search` and Task to `subagent`. Keep unknown names as `other`. Decode nested errors and nonzero shell exits. Retain requested Task type/model and any native duration, never invented child events or timings. Do not serialize opaque conversation objects.
- [ ] **Implement `captureCursor`.** Emit main-thread steps immediately, assigning one-based turns. Scope call IDs by `turnIndex`, pair by SDK call ID and join visible text fragments at tool and step boundaries. Ignore reasoning and nested Task updates. Never double-count a second event surface. The terminal `result` supplies `finalText` without duplicating the last text event. Use one usage snapshot, not event plus result. Input includes cached tokens. Unreported usage and cost stay null.
- [ ] **Implement `parseCursor` and `countCursorTurns`.** Validate the private frames before `numbered` and `callsOf`. A missing end alone means `unfinished: true`. Conflicting IDs, unmatched completions, an unconfirmed read or an unpaired call on success are errors, not excusable missing endings. With `maxSteps` configured, only `run_limit_reached` maps to `hitMaxTurns: true, error: null`. Preserve partial events for `endOf`. Count distinct step starts, never tool calls or child steps.
- [ ] **Run green:** `npx vitest run src/cursor-stream.test.ts src/limits-units.test.ts src/session-end.test.ts --coverage.enabled=false`. Expect all assertions, including the missing-file and cache-hit controls, to pass.
- [ ] **Commit:** `git add src/harnesses/cursor-{stream,tools}.ts src/cursor-stream.test.ts && git commit -m "feat: translate local Cursor SDK steps and tool results"`.

### Task 3: Ship an optional, credential-safe SDK worker

**Files:** Create `src/harnesses/cursor-runtime.ts`, `src/harnesses/cursor-worker.ts`, `test/fixtures/cursor-sdk.mjs` and `src/cursor-worker.test.ts`. Modify `package.json:11-24,42-46`, `package-lock.json`, `knip.jsonc:10-19` and `src/package.test.ts:23-53,102-158`.

**Interfaces:** Consumes `Emit`, `CursorFrame` and `captureCursor` from Task 2. `cursor-runtime.ts` exports `cursorRuntime(): { url: string; version: string } | null` and `CURSOR_RUNTIME = "@cursor/sdk@1.6.0"`. `cursor-worker.ts` exports `runCursor(request: CursorRequest, emit: Emit, load: () => Promise<unknown>): Promise<void>` and `type CursorRequest = { v: 1; model: string; prompt: string; turnIndex: number; maxSteps: number | null }`. Later tasks extend the request at both ends.

- [ ] **Write failing tests.** The fixture exports `JsonlLocalAgentStore` and a minimal `Agent` with `create`, `send` on the returned handle, `wait` on the run and handle disposal. Its `send` delivers a step and a visible `pong` through `onDelta`. Use the existing `installed()` project, first with no SDK and then with this fixture as `node_modules/@cursor/sdk`. Its manifest names the exact package, version, module type and `exports` entry. Clear inherited overrides. Use only a dummy key. Never import the real peer in tests.

  ```ts
  // "an absent peer never breaks other harnesses"
  expect(files).toContain("dist/harnesses/cursor-worker.js");
  expect(files.some((f) => f.includes("node_modules/@cursor"))).toBe(false);
  // "the key is removed before import" (stub CURSOR_API_KEY to a dummy marker)
  expect(keySeenAtImport).toBeUndefined();
  expect(created.apiKey).toBe("fixture-key");
  expect(created.local).toMatchObject({
    settingSources: ["user"],
    enableAgentRetries: false,
  });
  expect(parseCursor(lines(...frames)).finalText).toBe("pong");
  expect(JSON.stringify(frames)).not.toContain("fixture-key");
  ```

- [ ] **Run red:** `npx vitest run src/cursor-worker.test.ts src/package.test.ts --coverage.enabled=false`. Expect the worker or its packed entry to be absent.
- [ ] **Implement `cursorRuntime`.** Declare `@cursor/sdk: "1.6.0"` in `peerDependencies` with `peerDependenciesMeta["@cursor/sdk"].optional: true`. Regenerate the lock with `npm install --package-lock-only --ignore-scripts`. Resolve the public ESM entry relative to the package module, verify the owning manifest and Node floor without importing the SDK, and return null for missing, incompatible or incomplete installs. No global lookup, `cwd` fallback or static SDK import. Narrow the dynamically loaded module at the worker boundary.
- [ ] **Implement the private entry.** Register `src/harnesses/cursor-worker.ts` as a Knip entry. Guard direct execution as in `src/mcp/mock-server.ts:831-859`. Decode one request from stdin. Reject malformed input, an empty model, missing `TMPDIR` or missing `CURSOR_API_KEY` before inference. Remove the key from the worker environment before calling `load`, which imports only the resolved URL.
- [ ] **Configure the actor.** Pass the key as `apiKey`, `model: {id: request.model}` and `local: {cwd: process.cwd(), store, settingSources: ["user"], enableAgentRetries: false, subagentInherit: {}}`. Use `new JsonlLocalAgentStore(path.join(tmpdir(), "sessions"))` so checkpoints stay out of workspace and home archives. Do not set `local.fs`. Limit initial tools to `read`, `edit`, `delete`, `grep`, `glob`, `ls`, `shell` and `task`. `write` is not an accepted standalone allowlist name.
- [ ] **Connect `runCursor`.** Send the exact prompt once. Forward `limits.maxSteps` only when set. Use `onDelta` and `wait()` as in Task 2. Close the handle in `finally` and await disposal before exit. Emit only protocol lines on stdout. A failed import or send produces one sanitized error terminal, never an SDK object, stack or prompt dump. Preserve `HTTP 429` for `looksRateLimited`. Do not retry a rejected key or silently drop a rejected limit.
- [ ] **Run green:** `npm run build && npx vitest run src/cursor-worker.test.ts src/package.test.ts --coverage.enabled=false`. Expect the offline tarball test and fake SDK run to pass. Verify no secret appears on either output stream even when the fake SDK throws the marker.
- [ ] **Commit:** `git add package.json package-lock.json knip.jsonc src/harnesses/cursor-{runtime,worker}.ts test/fixtures/cursor-sdk.mjs src/{cursor-worker,package}.test.ts && git commit -m "feat: package a local Cursor SDK worker behind an optional peer"`.

### Task 4: Route the existing Cursor harness through the worker

**Files:** Replace `src/harnesses/cursor.ts:22-176`. Modify `src/harnesses/index.ts:39-46,99-133`, `src/commands/list.ts:19-61`, `src/probe.ts:200-232,249-270`, `src/prepare.ts:213-254,324-349`, `src/meta.ts:115-129`, `src/run-key.ts:106-147`, `src/input-hash.ts:45-75` and `src/rejudge-plan.ts:104-117`. Replace `test/fixtures/cursor.stream.jsonl` and its provenance in `test/fixtures/README.md`. Test the adapters listed below and `src/{package,run-key,resume-keys,rejudge-cases}.test.ts`. Update `src/docs/reference.ts:265-288` and `docs/src/content/docs/agents/how-they-run.md`.

**Interfaces:** Consumes Tasks 1–3, `RunInput`, `Invocation`, `placeSkills` and `withIndexes`. Produces `cursor.invocation(input: RunInput): Invocation`, `cursor.parse = parseCursor`, `cursor.countTurns = countCursorTurns` and the existing `findBin(harness, env): string | null`. Keep `id: "cursor"`, `bin: "node"`, `argvRevision: 2`, `reportsCost: false`, `status: "unverified"`.

- [ ] **Write failing tests.** Run the packed `check --harness cursor --model gemini-4-neon --subject none --json` before and after installing Task 3's fixture. Read row 0 each time. In `src/invocation.test.ts` pass a multiline prompt starting with `--` and `maxTurns: 1`. In `src/run-key.test.ts` use otherwise identical plans at revisions 1 and 2.

  ```ts
  // "Node and cursor-agent alone do not install Cursor"
  expect(withoutPeer).toMatchObject({ installed: false, ran: null });
  expect(withPeer).toMatchObject({ installed: true, ran: true, skills: null });
  // "a prompt is data, and no copied login is required"
  expect(JSON.parse(invocation.stdin ?? "")).toMatchObject({
    prompt,
    turnIndex: 0,
    maxSteps: 1,
  });
  expect(invocation.args).not.toContain(prompt);
  expect(cursor.authFiles).toEqual([]);
  expect(runKey(sdkPlan)).not.toBe(runKey(cliPlan));
  ```

- [ ] **Test refusals.** In `invalid Cursor options launch nothing`, assert `expect(ran.status).toBe(2)` and zero launches for a plugin subject, an absent effective actor model, `--isolated` or `--max-cost 1`. In `the case cannot supply the SDK`, put a fake SDK only inside the case workspace and assert `expect(withoutPeer.installed).toBe(false)`.
- [ ] **Run red:** `npx vitest run src/invocation.test.ts src/package.test.ts src/run-key.test.ts --coverage.enabled=false`. Expect the CLI launch or a missing SDK-backed row.
- [ ] **Select the worker.** Preserve explicit Node-compatible executable overrides. Otherwise return `process.execPath` for Cursor only if Task 3 resolves the peer. The invocation passes the absolute sibling `cursor-worker.js` as the sole argument. Use the same installation diagnostic in `list`, `check` and selection: `Cursor needs Node >=22.13 and @cursor/sdk@1.6.0 installed alongside skill-evals`. Record the SDK version in `harnessVersions`, not `node --version`.
- [ ] **Validate selection.** In `prepare`, require `caseDef.model ?? options.model` for each applicable Cursor case. In `resolveAll`, reject plugin subjects for an active Cursor actor. Use `UsageError` with `--model` or the skills-directory remedy. Keep `check` failures local to their row. Do not require credentials for `list`, `plan`, `validate` or `--dry-run`.
- [ ] **Replace the launcher and parser.** Use `authEnv: ["CURSOR_API_KEY"]`, no copied auth files, and `CURSOR_CONFIG_DIR` under the run home. Retain `placeSkills` and `args.path` extraction. Construct stdin from `input.prompt`, `input.turn.index`, `input.model` and `input.maxTurns`. Preserve `exec`, `turnWatch`, sandboxing and group cleanup. If a sandbox masks the worker or peer, fail with an installation diagnostic. Never rerun unconfined or expose the whole project.
- [ ] **Keep evidence distinct.** Include `CURSOR_RUNTIME` only for a Cursor actor in `inputHash` and `runKey`. Do not rescore an unhashed legacy Cursor record as SDK evidence. Keep old reports readable and other harness hashes unchanged. Verify `--resume` reuses an identical SDK slot, but not a CLI slot. Record the migration and the changed override semantics in the harness guide.
- [ ] **Switch fixtures atomically.** Replace the CLI example with a labeled, hand-built v1 worker stream. Port Cursor-specific expectations in `src/{adapters,adapters-edges,adapters-transcript,adapter-skills,tools,transcript-fixes,dispatch-metadata,invocation}.test.ts`. Exercise the same success and failure cases in the new format. Use Codex for the no-counter regression in `src/limits.test.ts:211-235`. Update `src/{applicability,transcript-run}.test.ts` for `history`, `subagents`, `assistantText` and `turnGrouping` only. Preserve negative tests for unsupported output checks.
- [ ] **Run green:** `npm run docs:reference && npm run build && npx vitest run src/adapters src/adapter-skills src/tools.test.ts src/transcript src/dispatch-metadata src/invocation src/limits src/applicability src/run-key src/resume-keys src/rejudge-cases src/package src/docs/reference --coverage.enabled=false`. Expect the packed child to answer and the unsupported cases to stay inapplicable.
- [ ] **Commit:** Stage only the named files and their generated pages. Run `git commit -m "feat: run the cursor harness through the packaged SDK worker"`.

### Task 5: Prove discovery on the connection the SDK used

**Files:** Modify `src/mcp/mock-server.ts:73-89,282-295,342-367,781-829` and `src/mcp/journal.ts:146-191`. Test `src/mcp-journal.test.ts`, `src/mcp-standalone.test.ts` and `src/mcp-sequence.test.ts`. Update `docs/design/mcp-mocks.md` with the private record format.

**Interfaces:** Consumes `ServerSpec`, `McpCatalog` and the existing `CALLS_LOG`. Add `ReadyRecord = {ready: string; turn: number; tools: string[]}` to `JournalRecord`. Extend `serve(spec: ServerSpec, streams: Streams, log?: string, discoveryTurn?: number): Promise<void>` and `finishJournal(raw: string, catalog: McpCatalog, requiredTurns?: readonly number[]): {calls: McpCall[]; problems: string[]}`. No change to public `McpCall`.

- [ ] **Write failing tests.** Use the `catalog` and `line` in `src/mcp-journal.test.ts`. Test `discovery is per server and turn and never consumes a reply`.

  ```ts
  const ready = line({ ready: "tracker", turn: 0, tools: ["get"] });
  expect(finishJournal("", catalog, [0]).problems).toHaveLength(1);
  expect(finishJournal(ready + ready, catalog, [0])).toEqual({
    calls: [],
    problems: [],
  });
  expect(finishJournal(ready, catalog, [0, 2]).problems).toHaveLength(1);
  expect(finishJournal(ready, catalog).problems).not.toEqual([]);
  expect(
    finishJournal(ready + admit({}) + completion, catalog, [0]).calls[0]
      ?.response.text,
  ).toBe("ok");
  ```

- [ ] **Exercise the standalone transport.** In `only a matching handshake proves readiness`, drive the staged Node process with real JSON-RPC lines. Assert `expect(readyRows).toHaveLength(0)` for spawn only, list before initialization, notifications and malformed requests. After successful initialization and a list response on the same connection assert `expect(readyRows).toHaveLength(1)`. A different connection cannot complete the first one's handshake.
- [ ] **Run red:** `npx vitest run src/mcp-journal.test.ts src/mcp-standalone.test.ts --coverage.enabled=false`. Expect the empty journal to be accepted or the new record rejected.
- [ ] **Record discovery.** Opt in only with a staged `CALLS_LOG` and a nonnegative integer `DISCOVERY_TURN` in the mock's own environment. Track successful responses in `serve`, not in the pure `handleLine` player. After answering `initialize` and `tools/list` on the same connection, append the server name, zero-based turn index and sorted advertised names with `appendRecord`. Never probe from a second client. Keep the staged server self-contained.
- [ ] **Verify discovery.** Parse the exact new shape. Skip readiness when advancing queues. At finalization compare each descriptor set to the sealed catalog. Require every selected server for each required turn, tolerate duplicate valid handshakes and reject malformed, unexpected or stale receipts. With `requiredTurns` absent the old two-shape protocol stays strict. Never export a receipt as a call.
- [ ] **Run green:** `npx vitest run src/mcp-journal src/mcp-standalone src/mcp-sequence src/mcp-trust --coverage.enabled=false`. Expect existing replay, forgery, concurrent admission and standalone tests to pass without changing old fixtures.
- [ ] **Commit:** `git add src/mcp/{mock-server,journal}.ts src/mcp-{journal,standalone,sequence}.test.ts docs/design/mcp-mocks.md && git commit -m "feat: attest mock discovery without consuming queued replies"`.

### Task 6: Run existing mock cases through Cursor

**Files:** Create `src/mcp/stdio.ts`, `src/harnesses/cursor-mcp.ts` and `src/cursor-mcp.test.ts`. Modify `src/harnesses/claude-code-mcp.ts:1-27,49-55`, `src/harnesses/claude-code.ts:19-25,276`, `src/harnesses/harness.ts:93-113`, `src/harnesses/cursor{,-tools,-stream,-worker}.ts`, `src/mcp/stage.ts:269-322` and `src/session.ts:228-258`. Test `src/{mcp-case,applicability,package}.test.ts` and extend `test/fixtures/cursor-sdk.mjs`.

**Interfaces:** Consume Task 5's `requiredTurns`. Move `writeMcpConfig(servers: McpServerEntry[], input: McpRegistration): void` and `MCP_CONFIG = "servers.json"` to `src/mcp/stdio.ts`. Add `mcpDir: string | null` to `CursorRequest` and `cursorServers(dir: string, turnIndex: number): Record<string, Omit<McpServerEntry, "name"> & {type: "stdio"}>` to `cursor-mcp.ts`. Add `Harness.mcpDiscovery?: "journal"` and an optional fourth argument `requiredTurns?: readonly number[]` to `withMockLog`.

- [ ] **Write the failing integration test.** In the installed project, load `examples/cases/mcp-mocks` unchanged. Have the fixture SDK talk to the supplied stdio command, not read expected answers. Run a normal lookup, a no-call case with successful discovery, and the same no-call case with no handshake. For the broken case add a judged check with `--judge-harness claude-code` and the existing fake executable. Cursor cannot judge until Task 8.

  ```ts
  // "a successful lookup and an unavailable mock cannot both pass"
  expect(lookup.checks.map((c) => c.score)).toEqual([1, 1, 1]);
  expect(lookup.toolCalls).toMatchObject([
    { kind: "mcp", name: "tracker.get_issue", input: { id: "SHOP-7" } },
  ]);
  expect(idle.score).toBe(1);
  expect(broken.score).toBeNull();
  expect(broken.mcpProblems?.join(" ")).toMatch(/tracker.*discovery/);
  expect(broken.judge).toBeNull();
  ```

- [ ] **Test order and errors.** In `two repeated lookups straddle a read`, use `river-desk.lookup` with `{ticket:"R-01",payload:{count:2,flags:["blue","green"]}}` twice. Script a success and an error, then request an unscripted `R-02`. Assert `expect(calls.map(c => c.kind)).toEqual(["mcp","read","mcp","mcp"])`, `expect([...failedCalls(transcript)]).toEqual([2,3])` and `expect(problems).toEqual([])`. Change one argument, answer or error bit and expect a mismatch.
- [ ] **Test missing evidence.** In `empty is not missing`, stage `"START_" + "X".repeat(45000) + "_END"`. Assert `expect(record.score).toBeNull()` for an observed `""`, an absent result and a truncated result. An intentionally scripted empty reply paired with `""` must pass. In `only staged mocks run`, assert zero starts for an extra home server and `expect(mockSawKey).toBe(false)` from a dummy child.
- [ ] **Run red:** `npx vitest run src/cursor-mcp.test.ts src/package.test.ts --coverage.enabled=false`. Expect `needs mcp` or a missing server binding.
- [ ] **Wire registration.** Install the shared writer as `registerMcp` on both adapters. Keep Claude's existing file and flags. Pass `input.mcpDir` privately. Before `Agent.create`, read only that sealed config, preserve each server's command, args and `CALLS_LOG`, and add `DISCOVERY_TURN` only to that server. Add `mcp` to the allowed tools only for registered mocks. Reject extra `.cursor/mcp.json` files in selected settings roots before loading the SDK. Reject providers outside the registered set. Never let a tool inherit the key.
- [ ] **Decode the payload.** Use `toolKey(args.providerIdentifier, args.toolName)`, not name splitting. Record only `args.args` as input. Join the `item.text.text` strings in `result.value.content` in order without a separator. Take the failure bit from `result.value.isError`, even when the envelope says success. Discovery is not a business call. Keep `mcpCalls: "stream"` and never synthesize events from the log.
- [ ] **Enforce validity.** Select `mcpDiscovery: "journal"` only for Cursor. For one prompt pass `[0]` from `session` to `withMockLog`, then through `checkedJournal` to `finishJournal`. Require paired, nontruncated mock inputs and replies with an explicit error bit before accepting the ordinary comparison. A corrupt seal, missing receipt, lost output or discrepancy goes into `mcpProblems`. Do not populate startup inventory from the config.
- [ ] **Declare `mcp`.** In `src/mcp-case.test.ts:58-78` move Cursor from the missing list to the applicable group with Claude Code. Pin the added capability in `src/applicability.test.ts` and leave `toolOutputs` off.
- [ ] **Run green:** `npm run docs:reference && npx vitest run src/cursor-mcp src/mcp src/package src/applicability src/docs/reference --coverage.enabled=false`. Expect the real stdio tests, the Claude regressions and the negative controls to pass.
- [ ] **Commit:** Stage the listed MCP, adapter, fixture, session, test and reference files. Run `git commit -m "feat: run Cursor against verified local MCP mocks"`.

### Task 7: Continue a conversation without sharing attempts

**Files:** Modify `src/harnesses/cursor{,-worker,-stream}.ts`, `src/session.ts:250-258` and `test/fixtures/cursor-sdk.mjs`. Create `src/cursor-turns.test.ts`. Update `src/turns-adapters.test.ts:42-57` and `src/applicability.test.ts:129-165`. Reuse `src/turns.ts:73-101,154-185,223-267` and `src/turn-merge.ts:109-160`.

**Interfaces:** Extend `CursorRequest` with `sessionId: string | null` and `compact: boolean` from `RunInput.session` and `RunInput.turn.event`. Use the SDK's `Agent.create(options)`, `Agent.resume(agentId, options)` and `agent.summarize()`. Produce `Parsed.sessionId` from the returned `agent.agentId` and `lifecyclePart("compact")` only on success.

- [ ] **Write failing tests.** Send `remember IRIS-451`, a follow-up, `resume`, `compact`, a recall request, `clear` and a fresh request. Record one action per worker launch. Count the handle resumed to summarize as `summarize`. Reuse one SDK call ID for two reads in different turns. In a separate two-job test, give both attempts a `tracker` queue of `running`, then `success`.

  ```ts
  // "the same attempt resumes from disk, while clear changes identity"
  expect(actions).toEqual([
    "create",
    "resume",
    "summarize",
    "resume",
    "create",
  ]);
  expect(new Set(ids.slice(0, 4)).size).toBe(1);
  expect(ids[4]).not.toBe(ids[0]);
  expect(replies).toEqual(["saved", "IRIS-451", "IRIS-451", "FRESH"]);
  expect(resultsByCall(merged.transcript).size).toBe(2);
  // "parallel attempts share neither a session nor a reply queue"
  expect(firstReplies).toEqual(["running", "running"]);
  expect(new Set(firstIds).size).toBe(2);
  ```

- [ ] **Test continuity failures.** In `a lost session cannot silently start over`, assert `expect(record.score).toBeNull()` for a changed ID or missing checkpoint. In `a finished run is not a completed summary`, require the same result when the summary event is absent, fails or reports fallback. For `--keep-workspaces`, assert the archive contains neither the session store nor the dummy key.
- [ ] **Run red:** `npx vitest run src/cursor-turns.test.ts src/turns-adapters.test.ts --coverage.enabled=false`. Expect `multiTurn` to be missing or the second handle to forget the label.
- [ ] **Implement continuity.** Reopen Task 3's store in each worker. Resume only the previous local ID in that store. Refuse cloud IDs, mismatches or a missing checkpoint, without starting a replacement conversation. Reapply tools, model, settings, server definitions and retry policy on each send. Keep the runner's `clear` and `resume` events process-free. Place the subject only on `input.turn.index === 0`.
- [ ] **Implement compaction.** On the resumed handle call `summarize()`, not `send("/compact")`. Check `run.stream()` for a `summary` event with `status: "completed"` and no fallback and require `wait().status` to be `finished`. Emit the lifecycle event, not the summary text. Preserve the last answer in `assemble`. Keep history via `renderPreamble` and `withPreamble`, not a fabricated SDK checkpoint.
- [ ] **Scope mock proof to sent turns.** For multi-turn trials require discovery for every unskipped prompt's `TurnRecord.turn - 1`, not for a lifecycle event. Keep one queue across turns, including after `clear`. Do not register tools for summarization. Test a second prompt with only the first receipt and require `expect(record.score).toBeNull()`.
- [ ] **Declare the session capabilities.** Add `multiTurn`, `resume`, `clear` and `compact` together. Keep `userInvoke`, `askUser`, `historyNative` and `sessionStore` absent.
- [ ] **Run green:** `npm run docs:reference && npx vitest run src/cursor-turns src/turns src/history src/mcp src/applicability src/docs/reference --coverage.enabled=false`. Expect correct turn slices and a fresh store on retry.
- [ ] **Commit:** Stage the listed session, Cursor, fixture, test and reference files. Run `git commit -m "feat: resume and compact Cursor conversations within an attempt"`.

### Task 8: Make a Cursor judge unable to act

**Files:** Modify `src/harnesses/cursor{,-worker}.ts`, `src/run-key.ts:134-148`, `src/score-checks.ts:137-156`, `src/rejudge-run.ts:173-195`, `src/prepare.ts:169-180` and `test/fixtures/cursor-sdk.mjs`. Test `src/{judge-tools,budget-usage,isolated-judge,rejudge-judge,judge-cache,package}.test.ts`. Update `docs/src/content/docs/{safety,guides/judged-checks}.md`.

**Interfaces:** Consume `RunInput.noTools`, `judgeModelOf`, `requireIsolation` and `JUDGE_LIMITS` from `src/startup.ts:10-11`. Add `noTools: boolean` to `CursorRequest`. Produce `Harness.noTools: true` and the existing `judgeAsker` reply shape. Do not introduce a separate judge API.

- [ ] **Write failing tests.** Give the judge an answer asking it to read a fixture marker, with the actor configured for skills and MCP. Have the offline peer return `{"reason":"2 + 2 = 4.","verdict":"pass"}`. Test Cursor judging its own answers, a different actor and a `rejudge` of an isolated archive.

  ```ts
  // "the actor's settings and capabilities do not follow its answer"
  expect(judgeOptions).toMatchObject({
    tools: [],
    local: { settingSources: [] },
  });
  expect(judgeOptions.mcpServers).toBeUndefined();
  expect(judgeSend.limits).toEqual({ maxSteps: 1 });
  expect(judgeToolCalls).toHaveLength(0);
  expect(record.checks.find((c) => c.type === "judge")?.score).toBe(1);
  expect(isolated.status).toBe(2);
  expect(judgeStartsForIsolated).toBe(0);
  ```

- [ ] **Run red:** `npx vitest run src/judge-tools src/rejudge-judge src/package --coverage.enabled=false`. Expect the current no-tools guard to reject the judge or the isolated rejudge to lack a refusal.
- [ ] **Implement the judge path.** On `input.noTools === true` create a fresh session with no subject, `settingSources: []`, `tools: []`, no servers and one step. Reject tool calls, a second step, a limit stop or a malformed terminal. Keep the existing `judgeSetup` model and per-case override. If an applicable Cursor judgment lacks a model, name `--judge-model` in the usage error. Set `noTools: true` only with this path. Keep `requireSafeJudge` for all other harnesses.
- [ ] **Protect historical judgments.** In `requireJudge`, apply the existing isolation check to the actual harness judge on an isolated source before rescoring. Include the Cursor revision and `CURSOR_RUNTIME` in the judge component of `runKey` and `Via.path` for a Cursor harness judge only. Test `expect(oldVoteHits).toBe(0)` and a same-SDK cache hit. API and non-Cursor keys must not change.
- [ ] **Run green:** `npx vitest run src/judge src/budget-usage src/isolated-judge src/rejudge src/run-key src/package --coverage.enabled=false`. Expect zero judge tool calls, no judge on invalid mock runs, and `--max-cost` refusal even when only the judge uses Cursor.
- [ ] **Commit:** Stage the listed files. Run `git commit -m "feat: allow tool-free Cursor judging without weakening isolation"`.

### Task 9: Install subject rules without scoring them as edits

**Files:** Create `src/harnesses/cursor-rules.ts` and `src/cursor-rules.test.ts`. Modify `src/harnesses/{cursor,cursor-worker,shared}.ts`, `src/{session,session-attempt,turns,workspace}.ts`, `src/applicability.test.ts` and `docs/src/content/docs/guides/rules-hooks-preconditions.md`. Reuse `src/subject-rules.ts:150-173`, `src/rules-clash.ts:73-119` and `src/rules-install.ts:44-59`.

**Interfaces:** Produce `cursorRulesTargets(files: RulesFile[]): RulesTarget[]` and `installCursorRules(files: RulesFile[], dirs: Pick<RunInput, "home" | "workspace">): string[]`. Carry `projectRules?: boolean` on `RunInput` and `projectRules: boolean` in the worker request. Extend `prepareRun`'s options with `beforeSeed?: () => string | null`.

- [ ] **Write failing tests.** Plant `rules/nested/label.md` and an instruction file using `ruledSubject`. Use `rules=off` as a control. Include a workspace collision, a setup-created collision and a later agent edit of the installed file.

  ```ts
  // "staged instructions belong to the seed, not the agent"
  expect(record.rules).toEqual({
    installed: [
      "workspace/.cursor/rules/nested/label.mdc",
      "workspace/AGENTS.md",
    ],
    reportedLoaded: null,
  });
  expect(record.changedFiles.created).toEqual([]);
  expect(afterEdit.changedFiles.modified).toContain("AGENTS.md");
  expect(fixtureClash.status).toBe(2);
  expect(setupClash.score).toBeNull();
  ```

- [ ] **Run red:** `npx vitest run src/cursor-rules.test.ts --coverage.enabled=false`. Expect missing targets or an empty install list.
- [ ] **Implement placement.** Map the selected `.md` files to `.cursor/rules/<relative stem>.mdc` under the workspace, with area `.cursor/rules`. Prepend `---\nalwaysApply: true\n---\n` to their unmodified Markdown bodies. Copy the instruction file to `AGENTS.md`. Never overwrite existing paths or follow linked parents. Reject duplicate targets. Do not change the shared `.md` discovery rule.
- [ ] **Take the right seed.** In `session`, pass workspace-rule installation as `beforeSeed` to `prepareRun`. Invoke it once after successful setup and before both `copiesForCommands` and `snapshot` in `src/workspace.ts:141-160`. Retain installed paths and propagate failure. Do not reinstall in the existing post-setup branch. Preserve home-rule ordering for Claude and the no-layers path.
- [ ] **Select the rule source.** Propagate `projectRules` through `inputOf` and `inputFor` only for a real, nonempty workspace install. On those actor turns use `settingSources: ["user", "project"]` and `loadParentRules: false`. Recheck the selected roots for conflicting server config. Set `reportedLoaded` from SDK evidence alone, never from the installed paths.
- [ ] **Declare `rules` only.** Keep `hooks` and `rulesReport` absent. Assert `hook_fired` and `context_injected` still require their own evidence.
- [ ] **Run green:** `npm run docs:reference && npx vitest run src/cursor-rules src/rules-hooks src/workspace src/turns src/applicability src/docs/reference --coverage.enabled=false`. Expect the seed, collision and later-edit assertions to pass with `reportedLoaded: null`.
- [ ] **Commit:** Stage the listed files and changed snapshots. Run `git commit -m "feat: stage Cursor project rules before the workspace seed"`.

### Task 10: Qualify the installed package with real comparisons

**Files:** Create `test/cursor/kit/issue-title/SKILL.md`, `test/cursor/kit/rules/label.md`, `test/cursor/kit/AGENTS.md`, `test/cursor/skill-evals.config.json` and `test/cursor/cases/{idle,limited,judged,rules,talk}/case.json`. Add the files described below. Test in `src/{package,applicability,adapters,adapters-transcript,adapter-skills,capture-streams,verify-page}.test.ts`. Update `src/harnesses/cursor.ts`, `test/fixtures/{cursor-sdk.mjs,cursor.stream.jsonl,README.md}`, `README.md`, `CHANGELOG.md` and `docs/src/content/docs/{index,agents/verified,agents/verify-on-your-machine,guides/multi-turn,guides/migrate-from-0-0-1,guides/write-a-case}.md`.

**Interfaces:** Consume the existing `check --json` rows, `results.json` records, `.stream.jsonl`, `.transcript.json`, `.mock-log.jsonl` and `.final.md` files. Produce a sanitized real worker fixture and an evidence-backed capability declaration. No new case keys, flags or result schema.

- [ ] **Write failing tests.** In `packed Cursor distinguishes the two arms`, exercise the public `run` command using Task 3's offline peer and the original greeting and tracker cases. Sort by subject before asserting. In `the published capability set is exact`, compare to the ten names in the spec, not just their count.

  ```ts
  expect([...cursor.capabilities].sort()).toEqual([
    "assistantText",
    "clear",
    "compact",
    "history",
    "mcp",
    "multiTurn",
    "resume",
    "rules",
    "subagents",
    "turnGrouping",
  ]);
  expect(greetings.map((r) => r.score)).toEqual([0, 1]);
  expect(tickets).toHaveLength(2);
  expect(tickets[0]?.skillEvents).toEqual([]);
  expect(tickets.map((r) => r.checks.map((c) => c.score))).toEqual([
    [1, 1, 1],
    [1, 1, 1],
  ]);
  expect(tickets.map((r) => r.finalText.includes("TIDAL_MARBLE_52"))).toEqual([
    false,
    true,
  ]);
  expect(tickets[1]?.skillEvents[0]).toMatchObject({
    skill: "issue-title",
    via: "file_read",
    resolved: true,
    index: 0,
  });
  expect(
    tickets.every((r) => r.subjectLoaded === null && r.costUsd === null),
  ).toBe(true);
  ```

- [ ] **Run red:** `npx vitest run src/package.test.ts src/applicability.test.ts --coverage.enabled=false`. Expect the new kit or the two-arm proof to be missing. Do not label a fake capture `real-model`.
- [ ] **Build the opt-in fixtures.** Keep `test/real` and `examples/cases/mcp-mocks` unchanged. Describe `issue-title` as the procedure for SHOP ticket titles. Its body directs one `tracker.get_issue` lookup and adds `TIDAL_MARBLE_52` before `done`. Keep the marker out of the description and prompt. Set `cases: "cases"`, `rules: "rules"` and `instructionFile: "AGENTS.md"` in the dedicated config, without a model or credential. Use `prompt.md` except for `talk`:

  | Case      | Inputs and check                                                                                                                                                                                |
  | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `idle`    | Select `mcp: ["./mcp/tracker"]` with a schema-only `mcp/tracker/get_issue.json` and no replies. Request a one-word greeting. Require `tool_not_called` with `kind: "mcp"` plus valid discovery. |
  | `limited` | Put a unique label in `workspace/label.txt`. Ask to read it before answering. Require a `read` and set `maxTurns: 1`.                                                                           |
  | `judged`  | Ask for the sum of 2 and 2. Use a binary judge rubric that passes only the answer 4.                                                                                                            |
  | `rules`   | Put `BLUE-COVE` in `label.md` and `SAIL-17` in `AGENTS.md`. Request both local codes or `MISSING`. Check each code separately.                                                                  |
  | `talk`    | `one.md` sets `IRIS-451`. `two.md` requests recall after `resume` and `compact`. `three.md` asks again after `clear`, with `FRESH` as the fallback. Use turn-local checks for both answers.     |

- [ ] **Extend the offline peer.** Read the staged skill when present, take its marker from the file and get the ticket from the actual stdio server. Do not condition responses on a subject label or output directory. Repeat the mock test with failure before `tools/list`. Require exit 3, null score and no judge, even for `idle`.
- [ ] **Run green offline:** `npm run build && npx vitest run src/package src/applicability src/cursor src/verify-page src/capture-streams --coverage.enabled=false`. Expect all tests to pass without a real key or SDK.
- [ ] **Run the live gate once.** Use a clean, approved environment with a configured key, no real integrations and the named model enabled. Review the fixtures before `--yes`. Run from the checkout root in Bash. Stop on a denied account or missing model. Do not substitute an automatic model or grant additional permissions.

  ```bash
  set -eu
  test -n "${CURSOR_API_KEY:-}"
  unset SKILL_EVALS_BIN_CURSOR
  work=$(mktemp -d)
  export SKILL_EVALS_STATE_DIR="$work/state"
  archive=$(npm pack --silent --pack-destination "$work")
  npm install --prefix "$work" --ignore-scripts --no-audit --no-fund "$work/$archive" @cursor/sdk@1.6.0
  bin="$work/node_modules/.bin/skill-evals"
  model=gemini-4-neon
  flags=(--harness cursor --model "$model" --reps 1 --jobs 1 --retries 0 --max-invalid 0 --yes)
  "$bin" check --harness cursor --model "$model" --subject none --json --out "$work/check"
  "$bin" score "${flags[@]}" --subject test/real/skills --cases test/real/cases --out "$work/real"
  "$bin" run "${flags[@]}" --a none --b test/real/skills --cases test/real/cases --case trigger --out "$work/greet"
  "$bin" run "${flags[@]}" --a none --b test/cursor/kit --cases examples/cases --case mcp-mocks --out "$work/tracker"
  (
    cd test/cursor
    "$bin" score "${flags[@]}" --subject none --not-case rules --out "$work/controls"
    "$bin" run "${flags[@]}" --case rules --a kit:rules=off --b kit:rules=on --out "$work/rules"
  )
  ```

- [ ] **Inspect the artifacts, not just exit codes.** `check` must say `installed: true, ran: true`. Expect three valid `real` records scoring 1. Require the greeting and tracker assertions above on both complete pairs. Check the returned skill body, actual call order and one matching journal entry per tracker arm. Expect valid `idle`, `limited.stoppedBy = "maxTurns"`, one usable judge vote, recall then `FRESH`, and rules scores 0 then 1. A wrong model answer is a failed observation, not grounds to rewrite its fixture. A skipped or invalid run does not certify support.
- [ ] **Verify refusals without spending.** In the same shell run the following checks. Require exit 2 and a diagnostic naming the unmet requirement. Do not edit a consumer's configuration.

  ```bash
  dry=(score "${flags[@]}" --subject none --cases examples/cases --case mcp-mocks --dry-run)
  rc=0
  "$bin" "${dry[@]}" --isolated || rc=$?
  test "$rc" -eq 2
  rc=0
  "$bin" "${dry[@]}" --max-cost 1 || rc=$?
  test "$rc" -eq 2
  ```

- [ ] **Record the evidence.** After the gate succeeds, sanitize the installed greeting stream with `scripts/capture-streams.sh`, inspect it manually, replace the hand-built fixture and adjust the parser expectations to the actual data. Run `scripts/capture-streams.sh --check test/fixtures/cursor.stream.jsonl`. Expect exit 0. Do not commit raw logs, local paths, credentials, private reasoning or workspace archives. Only now change `status` to `real-model` and update the status test.
- [ ] **Publish accurate guidance.** Document the optional installation, explicit model, override migration, confirmed SDK version, command examples, what the journal verifies and the withheld flags. Keep the README and docs landing page in sync. Explain that proof of a read is not a startup list, that `--sandbox` is not `--isolated` and that a one-repetition smoke test is not evidence of lift.
- [ ] **Run the full gates:** `npm run docs:reference && npm run build && npm run format:check && npm run typecheck && npm run lint && npm test && npm run knip && npm run lint:lockfile && npm run lint:graph`. Then run `npm ci --prefix docs && npm run build --prefix docs`. Expect green gates, the existing 95% thresholds on all four coverage axes, a clean link check and no unexplained snapshot changes.
- [ ] **Commit:** Stage the reviewed fixtures, tests, status and docs only. Run `git commit -m "test: verify the packaged Cursor SDK harness with live skill comparisons"`.

## Completion boundary

The deliverable is a verified local SDK path for the existing runner. No launch may infer a skill inventory from staged files, mark a missing server connected, count an empty tool reply as missing or substitute `$0` for unknown cost. If a release gate fails, keep `unverified` and state the failing condition. A future SDK with a trustworthy startup report needs separate evidence before any change to `--isolated`.
