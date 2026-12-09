# Reusable MCP Mocks Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Define a server's tools once and let each case give each tool the replies it should return, in order.

**Architecture:** Load opt-in, schema-only server directories and join them with `case.json`'s `mcpResponses` by `server.tool`. Stage the result once per attempt; use that attempt's journal to select successive replies even if the harness starts a fresh stdio process. Keep the existing case-local loader and first-match dispatcher for legacy tools.

**Tech Stack:** TypeScript, Node.js `>=22` standard library, JSON Schema and Vitest. No new runtime dependencies.

**Spec:** [Mock MCP servers: proposed reusable definitions and ordered replies](../../design/mcp-mocks.md#proposed-reuse-a-tool-definition-script-the-replies-in-each-case). The two JSON examples there are the authoring interface; the types below are internal.

## Global Constraints

- Shared files accept exactly `description` and `inputSchema`. Use `mcp: string[]` for directory references and `mcpResponses: { "server.tool": [...] }` for replies. No aliases, automatic imports or response defaults.
- One queue per qualified tool per attempt. No `times`, `once`, `after` or repeat-last setting. `when` is optional and guards only the head. No match or no remaining reply means `{ text: "no response matches", isError: true }`.
- Do not change the existing `<case>/mcp/<server>/<tool>.json` contract, first-match behavior, public loaded-case shape or hash inputs for cases that don't opt in.
- The mock executable stays a standalone stdio script. Keep the sealed `svc-*` layout, `CALLS_LOG` in server environment only, the existing writable-file exception, and one ordinary `McpCall` per answered call in the exported `.mock-log.jsonl`.

## Review Focus

1. A restarted server, a new turn and concurrent clients in **one** attempt share progress; a retry, repetition or parallel case using the same definitions starts fresh (Tasks 1 and 4).
2. A wrong pipeline ID must not skip the head to reach a later success; declared errors, missing interpolation arguments and exhaustion must not accidentally repeat replies (Task 1).
3. An unselected tool, linked directory, held-out subtree or duplicate server name must not silently become part of a case; an unconfigured but **selected** tool must still be listed (Tasks 2 and 3).
4. Changing just reply order must invalidate both reuse and rejudging; relocating the checkout or editing an unselected contract must not. Unmodified legacy cases keep their old hashes (Task 3).
5. A killed writer or inconsistent journal must not silently shift the queue or yield a trusted score. A shared definition or answer must not bypass the seal, blinding scan or stream/log cross-check (Tasks 1, 3 and 4).

---

## File map

- `src/mcp/mock-server.ts`, `src/mcp/types.ts`: legacy versus ordered dispatch; standalone process admission. New `src/mcp/journal.ts`: runner-side verification and projection to the existing public log.
- New `src/mcp/catalog.ts`, existing `src/mcp/mocks.ts`, `src/case-dirs.ts`: read shared contract directories and validate case replies without duplicating legacy regex or containment rules.
- `src/case-layers.ts`, `src/cases.ts`, `src/docs/schema.ts`: case registration, typed loaded inputs and generated schema. `src/mcp/stage.ts`, `src/run.ts`, `src/session-attempt.ts`: build the runtime server list and stage exactly those tools.
- `src/run-key.ts`, `src/input-hash.ts`, `src/blinding-agent.ts`, `src/applicability.ts`, `src/commands/explain.ts`: make every consumer see the same selected inputs.
- `examples/cases/`, `docs/src/content/docs/guides/write-a-case.md`, and the tests named below: author-facing example, scripted multi-turn acceptance and compatibility.

## Task 1: Serve an ordered reply stream across stdio processes

**Files:** Modify `src/mcp/types.ts:4-36` and `src/mcp/mock-server.ts:60-116,158-186,277-315`; create `src/mcp/journal.ts` and `src/mcp-sequence.test.ts`. Retain `src/mcp.test.ts` and `src/mcp-trust.test.ts` as legacy gates; Task 3 wires the journal reader into `src/mcp/stage.ts`.

**Interfaces:** Keep `McpTool` (legacy). Add `McpContract = Pick<McpTool, "description" | "inputSchema">`, `QueuedTool = McpContract & { sequence: McpResponse[] }`, `McpCatalog = { directories: Record<string, string>; tools: Record<string, Record<string, QueuedTool>> }`. Runtime tools are `McpTool | QueuedTool`. Implement `nextReply(sequence: readonly McpResponse[], index: number, args: Record<string, unknown>): { answer: McpAnswer; next: number }` and `finishJournal(raw: string, catalog: McpCatalog): { calls: McpCall[]; problems: string[] }`.

- [ ] **Red:** In `src/mcp-sequence.test.ts`, test `a guard checks only the head and a matched error consumes it`. Define `q` as `[{ when: { id: "^1$" }, text: "failed", isError: true }, { when: { id: "^2$" }, text: "{{who}}" }]`:

  ```ts
  expect(nextReply(q, 0, { id: "2" })).toEqual({
    answer: { text: "no response matches", isError: true },
    next: 0,
  });
  expect(nextReply(q, 0, { id: "1" })).toEqual({
    answer: { text: "failed", isError: true },
    next: 1,
  });
  expect(nextReply(q, 1, { id: "2" })).toEqual({
    answer: { text: 'missing argument "who"', isError: true },
    next: 2,
  });
  expect(nextReply(q, 2, { id: "1" }).answer.text).toBe("no response matches");
  ```

  Add `two live stdio clients consume one queue`: start two children on the same staged input and log, handshake both, then release one call to each. Assert `expect(texts.sort()).toEqual(["running", "success"])`; a third, newly started child sees `no response matches`. Interleave another tool, `tools/list`, a notification and an unknown tool: none uses a slot for `get_pipeline`. Repeating a legacy guarded call still returns its first match twice.

- [ ] **Run red:** `npx vitest run src/mcp-sequence.test.ts --coverage.enabled=false`. Expect a missing `nextReply` or a missing second reply, not a harness login failure.
- [ ] **Green:** Implement `nextReply` in the standalone server using existing `fits` and `fill`; dispatch by the staged `sequence` key. For run-scoped playback append a unique admission `{ claim, server, tool, input, at }` to `CALLS_LOG` **before** selecting a reply. Append each newline-terminated record with one checked `O_APPEND` write to the run's local file; fail on a short write. Fold admissions of this qualified tool in file order through the caller's own claim, not through EOF, timestamps or completed replies. Apply `nextReply` to advance only matching admissions. Append `{ done: claim, response }` before returning the result. Other processes need no lock or shared in-memory cursor. Without a log, the standalone binary may keep session-local indices for the lifetime of `serve`; legacy `respond` remains stateless.
- [ ] **Verify and export:** `finishJournal` pairs admissions with completions by unique claim ID, replays admissions against the catalog and emits ordinary `McpCall`s (no private fields). In mixed runs accept a bare legacy row only for a non-queued server; use the existing reader unchanged in legacy-only runs. Live readers need only the complete prefix through their own claim; missing, truncated, duplicate, orphaned or contradictory records at finalization are problems, not answered calls. Test `an incomplete claim is not an answered call` with `expect(result.calls).toHaveLength(0)` and `expect(result.problems).not.toEqual([])`; also test reverse completion order, a bare legacy row for a queued tool and a completion whose text disagrees with replay.
- [ ] **Run green:** `npx vitest run src/mcp-sequence.test.ts src/mcp.test.ts src/mcp-run.test.ts src/mcp-trust.test.ts --coverage.enabled=false`. Expect all tests to pass, including the legacy forged-log and modified-script checks.
- [ ] **Commit:** `feat: support per-attempt ordered MCP replies`.

## Task 2: Load one shared definition for multiple cases

**Files:** Create `src/mcp/catalog.ts` and `src/mcp-catalog.test.ts`; modify `src/case-dirs.ts:138-202` and `src/mcp/mocks.ts:18-149`.

**Interfaces:** Consume `McpCatalog`, `McpContract`, `QueuedTool` and existing `readResponse(value: unknown, where: string): McpResponse`. Produce `loadCatalog(where: { dir: string; file: string; root: string }, refs: readonly string[] | undefined, replies: unknown, localServers: readonly string[]): McpCatalog | undefined`.

- [ ] **Red:** Test `two cases share a contract but not their queues`. Plant just `_shared/mcp/gitlab-user/get_pipeline.json` and `_shared/mcp/gitlab-user/get_job.json`. Call `loadCatalog` for sibling cases `poll` and `fail` against that directory:

  ```ts
  expect(poll.tools["gitlab-user"]?.get_pipeline?.sequence).toEqual([
    { text: "running" },
    { text: "success" },
  ]);
  expect(fail.tools["gitlab-user"]?.get_pipeline?.sequence).toEqual([
    { text: "failed", isError: true },
  ]);
  expect(poll.tools["gitlab-user"]?.get_job?.sequence).toEqual([]);
  ```

  Table-test invalid references: absolute, missing, outside or equal to root, symlinked ancestor/tool, held-out `grader/` or `fixture/`, empty server and duplicate basename (including shared/local). For JSON errors assert `UsageError` names the source tool or `mcpResponses[server.tool]` and bad index: shared `responses`, typo in target, non-array, non-boolean `isError`, invalid regex and unsupported `times`. No refs and no replies yields `undefined`; replies without imports are an error.

- [ ] **Run red:** `npx vitest run src/mcp-catalog.test.ts --coverage.enabled=false`. Expect `loadCatalog` to be missing.
- [ ] **Green:** Resolve each case-relative server directory with the `directoryNamed` containment and held-out checks; reject link components below the cases root and non-regular tool files. Derive and validate server/tool names exactly as the legacy loader does. Validate contracts separately from legacy `readTool`; reuse `readResponse` for indexed queue entries. Build records with own-key lookups; join all selected contracts, including unstubbed tools. Do not write to source files or reuse queue state between calls to the loader.
- [ ] **Run green:** `npx vitest run src/mcp-catalog.test.ts src/mcp-layout.test.ts src/workspace-load.test.ts --coverage.enabled=false`. Expect shared-path failures and all current fixture/legacy layout tests to pass.
- [ ] **Commit:** `feat: resolve schema-only MCP server catalogs`.

## Task 3: Wire selected inputs through normal case workflows

**Files:** Modify `src/case-layers.ts:10-64`, `src/cases.ts:99-106,320-349`, `src/docs/schema.ts:210-257`, `src/mcp/stage.ts:73-90,140-163,229-254`, `src/run.ts` (session input), `src/session-attempt.ts` (input type), and the hash, blinding, applicability and `explain` consumers in the file map. Test in `src/mcp-case.test.ts`, `src/blinding-sources.test.ts`, `src/commands/explain.test.ts` and `src/docs/schema.test.ts`.

**Interfaces:** Call Task 2's `loadCatalog` while building shared case layers. Keep `Case.mcp?: McpSource` for legacy inputs; add `Case.mcpCatalog?: McpCatalog` **only** for imports. In `src/mcp/catalog.ts` provide `runMcpOf(one: Case): RunMcp | undefined` and `catalogHash(catalog: McpCatalog): string`. Define `RunMcp = McpSource | { catalog: McpCatalog; local?: McpSource; servers: string[] }` in `src/mcp/types.ts`. `stageMcp` and `startMcp` accept `RunMcp`; both branches expose sorted `servers` for the existing startup checks.

- [ ] **Red:** Plant the spec's polling case and a plain sibling. Test `hashes follow the selected definitions and ordered replies`: on freshly reloaded `Case` objects collect `[caseHash(one), inputHash(one, { harness: "claude-code", model: undefined })]`. After reordering just the two replies, and separately after editing only the shared description, assert:

  ```ts
  expect(after[0]).not.toBe(before[0]);
  expect(after[1]).not.toBe(before[1]);
  expect(plainAfter).toEqual(plainBefore);
  ```

  Also assert both hashes are unchanged after editing an unmounted server or moving the whole checkout. Capture one local-only MCP fixture's two pre-change digests before touching the hash functions; pin them alongside `src/case-hash.test.ts`'s existing non-MCP pins. Assert `tools/list` contains `get_job` even without replies and calling it yields `isError: true`; `explain` shows `_shared/mcp/gitlab-user` and `mcp`, not an absolute path. Test a mixed shared/local case with two distinct names and verify a harness without `mcp` skips it as well as a shared-only case. `validate` must report a blinding word in a selected reply or an unstubbed tool schema, but not one in an unselected server.

- [ ] **Run red:** `npx vitest run src/mcp-case.test.ts src/commands/explain.test.ts src/blinding-sources.test.ts src/docs/schema.test.ts --coverage.enabled=false`. Expect unknown case keys or missing loaded sources/capability.
- [ ] **Green — loader and CLI:** Register `mcp` (`texts`) and `mcpResponses` (`object`) in `LAYER_KEYS`. Generate the strict qualified-key/array/reply schema and dependency `mcpResponses` requires `mcp`; semantic and filesystem checks remain in `loadCatalog`. Cover loader/schema agreement on bad reply shapes. Use `runMcpOf` for applicability, session input and registered-server names, including mixed catalogs; only one registration per name. Render root-relative catalog directories in `explain` instead of serializing the catalog, and include the inferred `mcp` need in `askedBy`.
- [ ] **Green — runtime:** Write each shared tool as canonical `{description,inputSchema,sequence}` in `svc-*/servers/<server>/<tool>.json`; copy local server directories as before. Clean staging up on materialization failure. Pass the original catalog to `finishJournal` in `withMockLog`; add its problems to `mcpProblems`, preserve the independent stream cross-check and export only projected call rows. For queued calls with observable results, compare the actual stream input/result pairs to the projected pairs as a multiset per tool (concurrent completions may reorder). Test that a changed answer still fails even when both counts agree. Do not treat the writable journal as independent evidence of what the agent saw.
- [ ] **Green — identity and blinding:** For new catalogs only, append `sha256(canonical({ mode: "ordered-v1", tools: catalog.tools }))` to both hash inputs and exclude `mcpCatalog` from the serialized loaded case; keep existing local and non-MCP hash slots intact. Scan shared names, descriptions, schema strings/keys and reply texts directly from the **same snapshot** used for staging (`src/blinding-agent.ts:75-113`).
- [ ] **Run green:** `npm run docs:reference && npm run typecheck`; rerun the red command plus `src/case-hash.test.ts`, `src/mcp-isolation.test.ts` and `src/mcp-target.test.ts`. Expect passing tests and only the corresponding generated case schema and API/check reference changes.
- [ ] **Commit:** `feat: make shared MCP catalogs available to cases`.

## Task 4: Prove the authoring workflow with two cases and one tool file

**Files:** Create `examples/cases/_shared/mcp/gitlab-user/get_pipeline.json` and `examples/cases/pipeline-status/{poll,failed}/{case.json,prompt.md}`. Modify `src/docs/examples.test.ts:89-105` and `docs/src/content/docs/guides/write-a-case.md` (mock MCP servers); create `src/mcp-shared-run.test.ts`. Use the real-process helpers in `src/testing/runs.ts:49-68` and `src/testing/plant.ts`. Keep the legacy conditional target suites as compatibility coverage, not as mechanical migrations.

**Interfaces:** Exercise public `loadCases(casesDir)`, `scoreSubject(box, scoring)` and the existing `Harness.registerMcp` protocol. Both example cases reference `../../_shared/mcp/gitlab-user` from their nested case directories.

- [ ] **Red:** Test `polling across two turns and independent runs`. Script two `get_pipeline` calls with identical `{project_id:"42", pipeline_id:"9201"}`, one per turn; record actual `tool_result` outputs and exported `.mock-log.jsonl` rows rather than trusting the fake agent's final text. Assert, for each of two repetitions:

  ```ts
  expect(statusesFromTranscript).toEqual(["running", "success"]);
  expect(statusesFromLog).toEqual(statusesFromTranscript);
  expect(logRows).toHaveLength(2);
  expect(record.mcpProblems).toBeUndefined();
  ```

  Run the failure case concurrently: expect just `failed`. Exercise a fresh retry of the polling case after the first attempt stops after one call; expect `running` again. Confirm the shared source file is unchanged, no source path is in harness config/argv, and tampering with a staged shared definition invalidates the run. Reuse the sandbox bind-order assertion in `src/sandbox-run.test.ts`: sealed directory read-only, only `calls.log` writable.

- [ ] **Run red:** `npx vitest run src/mcp-shared-run.test.ts --coverage.enabled=false`. Expect missing example cases before adding them.
- [ ] **Green:** Add both examples, register `pipeline-status` in `FEATURE_EXAMPLES`, and link to them from the guide. Show the difference between sequential `mcpResponses` and legacy first-match `responses`; demonstrate exhaustion. Use a two-turn fixture for the test without changing the existing fake harness's process lifetime. Mark the design as implemented only after the acceptance tests pass, keeping its link target stable.
- [ ] **Verify:** `npx vitest run src/mcp-shared-run.test.ts src/docs/examples.test.ts src/mcp-target.test.ts src/mcp-trust.test.ts src/sandbox-run.test.ts --coverage.enabled=false`, then `npm run build && npm run format:check && npm run lint && npm run typecheck && npm test && npm run knip && npm run lint:graph`. Expect the fake-harness runs and existing compatibility cases to pass, no schema drift, and all four existing coverage thresholds met. No live GitLab or model account is required.
- [ ] **Commit:** `test: exercise shared pipeline tools across cases and turns`.
