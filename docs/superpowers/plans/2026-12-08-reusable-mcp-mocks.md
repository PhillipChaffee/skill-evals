# Reusable MCP Mocks Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Define a tool once, use it from any number of cases, and give every mock tool its replies in call order.

**Architecture:** A case explicitly lists its server directories in `mcp`. One loader joins the schema-only files with the case's `mcpResponses` by `server.tool`; one player consumes those replies across stdio processes in an attempt. Local and shared are paths, not modes. Replace the first-match implementation and migrate its callers in the same cutover.

**Tech Stack:** TypeScript, Node.js `>=22` standard library, JSON Schema and Vitest. No new runtime dependencies.

**Spec:** [Mock MCP servers: example, playback rules and migration](../../design/mcp-mocks.md#reuse-a-tool-definition-script-the-replies-in-each-case).

## Global Constraints

- All tool files accept exactly `description` and `inputSchema`. Use the same `mcp: string[]` for `./mcp/gitlab-user` and `../_shared/mcp/gitlab-user`. No implicit registration, aliases or response defaults.
- One queue per qualified tool per attempt. No `times`, `once`, `after` or repeat-last setting. `when` is optional and guards only the head. No match or no remaining reply means `{ text: "no response matches", isError: true }`.
- The authoring change is breaking. Give old suites a migration diagnostic, not a compatibility switch. Keep archived results readable and non-MCP case hashes unchanged.
- The mock executable stays a standalone stdio script. Keep the sealed `svc-*` layout, `CALLS_LOG` in server environment only, the existing writable-file exception, and one ordinary `McpCall` per answered call in the exported `.mock-log.jsonl`.

## Review Focus

1. Moving the same definition from local to shared changes neither `tools/list` nor any reply, including the first call after exhaustion (Tasks 1 and 4).
2. A guard mismatch must not skip the head. Declared errors and interpolation errors consume a matched reply; unrelated calls consume none (Tasks 2 and 4).
3. Simultaneous clients, a restarted server and a new turn share progress in **one** attempt; a retry, repetition or parallel case starts fresh. Interrupted or inconsistent journals must not yield a trusted score (Tasks 2–4).
4. An unmigrated suite must not quietly run without its servers. Alternatives in old response lists are not successive calls, and a scripted retry may need the same reply twice (Tasks 1 and 3).
5. A shared path must not bypass containment, blinding or the seal. Neither an old MCP result nor a changed reply order may be reused as the same input (Tasks 1, 3 and 4).

---

## File map

- `src/mcp/mocks.ts`, `src/mcp/types.ts`, `src/case-dirs.ts`: read the referenced directories, validate replies and build one catalog.
- `src/mcp/mock-server.ts`, new `src/mcp/journal.ts`, `src/mcp/stage.ts`: select replies, stage one snapshot and project the attempt's private journal to the existing public log.
- `src/case-layers.ts`, `src/cases.ts`, `src/docs/schema.ts`, `src/session-attempt.ts`: expose the single input through loading, validation and execution. Hashing, blinding, applicability and `explain` use that same input (Task 3).
- `examples/skills/demo/evals/mcp-mocks/`, `test/target/cases/external-sources-*/`, `src/testing/mcp.ts`: migrate checked-in and test-generated inputs; exercise real calls instead of relying on the fake agent's final answer.

## Task 1: Resolve local and shared paths to the same catalog

**Files:** `src/mcp/types.ts`, `src/mcp/mocks.ts` (contract, response and directory readers), `src/case-dirs.ts:138-201` (path guards); create `src/mcp-catalog.test.ts`.

**Interfaces:** `McpContract = { description: string; inputSchema: Record<string, unknown> }`; `QueuedTool = McpContract & { sequence: readonly McpResponse[] }`. `McpCatalog` has `servers` (sorted names), `directories` (server to root-relative path for diagnostics) and `tools` (server to tool name to `QueuedTool`). `loadCatalog(where: { dir: string; file: string; root: string }, refs: readonly string[] | undefined, replies: unknown): McpCatalog | undefined`.

- [ ] **Red:** Test `moving a contract changes only its source path`. Load identical `get_pipeline` and unstubbed `get_job` contracts from `./mcp/gitlab-user`, then from `../_shared/mcp/gitlab-user`, with the same case replies. Load a second case using the shared file with different replies:

  ```ts
  expect(local.tools).toEqual(shared.tools);
  expect(shared.tools["gitlab-user"]?.get_pipeline?.sequence).toEqual([
    { text: "running" },
    { text: "success" },
  ]);
  expect(other.tools["gitlab-user"]?.get_pipeline?.sequence).toEqual([
    { text: "failed", isError: true },
  ]);
  expect(local.tools["gitlab-user"]?.get_job?.sequence).toEqual([]);
  ```

- [ ] **Red:** Reject empty, absolute, missing, root/outside-root, symlinked and held-out `grader/` or `fixture/` references; invalid names, empty servers, linked tools and duplicate server basenames. Reject unknown reply targets, bad shapes/regexes and unsupported `times`. For either location assert an inline `responses` error names the tool file and `mcpResponses["gitlab-user.get_pipeline"]`. With no refs: an ordinary case has no catalog, supplied replies are an error, and an existing `<case>/mcp/` gets a diagnostic to add explicit references instead of losing its servers.
- [ ] **Run red:** `npx vitest run src/mcp-catalog.test.ts --coverage.enabled=false`. Expect missing `loadCatalog`.
- [ ] **Green:** Implement `loadCatalog` in `src/mcp/mocks.ts`. Reuse `directoryNamed`'s containment/held-out checks and the existing response validator. Reject symlink components below the cases root and non-regular tool files. Derive names from directory basenames and filenames; use own-key lookups. Read each selected file into the snapshot, join only declared targets, and normalize a missing queue to `[]`. Never read the rest of `_shared/` to discover servers.
- [ ] **Run green:** Rerun the red command plus `src/workspace-load.test.ts`. Both path forms and existing fixture containment tests must pass.
- [ ] **Commit:** `feat: resolve one MCP catalog from case-selected directories`.

## Task 2: Consume ordered replies across processes

**Files:** `src/mcp/mock-server.ts:60-116,158-186,277-315` (keep the server free of runtime package imports); create `src/mcp/journal.ts` for host verification and `src/mcp-sequence.test.ts` for playback tests.

**Interfaces:** `nextReply(sequence: readonly McpResponse[], index: number, args: Record<string, unknown>): { answer: McpAnswer; next: number }`; `finishJournal(raw: string, catalog: McpCatalog): { calls: McpCall[]; problems: string[] }`. The host replays with the same `nextReply` as the child.

- [ ] **Red:** Test `only the head can match`: start with `[{when:{id:"^1$"}, text:"failed", isError:true}, {when:{id:"^2$"}, text:"{{who}}"}]`. Assert the answer **and** next index:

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
  expect(nextReply(q, 2, { id: "1" })).toEqual({
    answer: { text: "no response matches", isError: true },
    next: 2,
  });
  ```

- [ ] **Red:** Test `two clients share two slots` using separate Node processes admitting calls against the same log and polling queue: `expect(texts.sort()).toEqual(["running", "success"])`. A third process gets `no response matches`. Test finalization with reversed completions, incomplete, duplicate, orphaned, truncated and contradictory records, including a bare exported `McpCall` planted in the live journal. Each invalid journal reports a problem; an unanswered admission emits no public call.
- [ ] **Run red:** `npx vitest run src/mcp-sequence.test.ts --coverage.enabled=false`. Expect missing `nextReply` or duplicate `running` answers.
- [ ] **Green:** Use `fits` and `fill` on the head only. For a known tool call append `{ claim, server, tool, input, at }` with a unique ID to `CALLS_LOG` **before** selection. Each newline-terminated record is one checked `O_APPEND` write to the attempt's local file; fail on a short write. Fold admissions of this tool through the caller's claim in file order, not through EOF, timestamps or completion order. Append `{ done: claim, response }` before returning the answer. Without `CALLS_LOG`, a standalone `serve` invocation owns its indices for that session and uses the same `nextReply`.
- [ ] **Green:** Implement `finishJournal`: pair unique admissions and completions, replay against the catalog and project valid completions to ordinary `McpCall`s. Finalization checks the whole file even when individual clients only needed a prefix. Never accept old public log rows as live playback state.
- [ ] **Run green:** Rerun `src/mcp-sequence.test.ts`; both processes must get distinct slots regardless of scheduling and every malformed journal must be detected.
- [ ] **Commit:** `feat: consume MCP replies in attempt admission order`.

## Task 3: Switch the runner and migrate every existing mock

**Files:** `src/case-layers.ts`, `src/cases.ts`, `src/docs/schema.ts`, `src/mcp/{mocks,mock-server,stage,types}.ts`, `src/session-attempt.ts`, `src/{applicability,blinding-agent,input-hash,run-key,rejudge-plan}.ts`, `src/commands/explain.ts`. Update the checked-in cases, `src/testing/mcp.ts`, the MCP and blinding test fixtures, and `src/package.test.ts` in this cutover so no checked-in user of the old format remains.

**Interfaces:** `Case.mcp?: McpCatalog` is the **only** loaded MCP field. `stageMcp(source: McpCatalog): StagedMcp` and `startMcp` take that catalog; `withMockLog` uses `finishJournal` from Task 2. The standalone command takes `<server> <directory> [case-json]`: it reads schema-only tool files and that case's `mcpResponses` (absent means no scripted replies).

- [ ] **Red — loading:** In `src/mcp-case.test.ts` and `src/docs/schema.test.ts`, test `a variant inherits the case's selection and replies` and `both paths reject embedded responses, even with --lenient`. In `src/commands/explain.test.ts` expect root-relative source paths and the `mcp` capability for either location. Verify a non-MCP harness skips a mock case even when none of its checks mention tools; a plain sibling remains applicable.
- [ ] **Red — identity:** Before switching the loader, capture a first-match fixture's `caseHash` and `inputHash`. In `src/case-hash.test.ts` and `src/rejudge-cases.test.ts` assert neither old digest is reused after migration. Keep the existing non-MCP pins. On fresh loads, swapping two replies or editing a selected shared schema changes both digests; editing an unselected sibling **outside the case** or relocating the checkout changes neither. Moving an unchanged definition local → shared keeps `inputHash`, not necessarily `caseHash`. Test that rejudge keeps an old MCP record with no `inputHash` unchanged instead of rescoring it.
- [ ] **Red — observed behavior:** In `src/mcp-target.test.ts`, assert `external-sources-auth-failure.retries` returns `authentication failed` twice and still fails exactly the one-call limit. Assert the sibling success case returns the chat account of the rollback. In `src/mcp-trust.test.ts`, a changed stream/journal answer with identical call counts must invalidate the run. In `src/blinding-sources.test.ts` expect a blinding word in a selected reply or unstubbed schema to be found for either source, but not in an unselected shared server.
- [ ] **Run red:** `npx vitest run src/mcp-case.test.ts src/docs/schema.test.ts src/mcp-target.test.ts src/mcp-trust.test.ts src/case-hash.test.ts src/rejudge-cases.test.ts src/commands/explain.test.ts src/blinding-sources.test.ts --coverage.enabled=false`. Expect unknown case keys, missing migration errors or incorrect playback, not missing credentials.
- [ ] **Switch the loader:** Register `mcp` and `mcpResponses` in `LAYER_KEYS`; generate a nonempty string-array schema for `mcp`, qualified keys and strict reply arrays for `mcpResponses`, and `dependentRequired` from replies to `mcp`. `layersOf` calls Task 1's `loadCatalog` once. Remove `McpSource`, implicit local registration and the inline-response reader. Use `catalog.servers` for applicability/startup, `catalog.directories` for `explain`, and `catalog.tools` for blinding (names, descriptions, schema keys/strings and reply texts).
- [ ] **Switch all playback:** Materialize schema-only tool files under `svc-*/servers/` and a sealed `replies.json` containing only `{mcpResponses}` from the snapshot. Never pass a source `case.json` or directory to the harness. Run every known tool through Task 2's player; delete the first-match `respond` implementation. `tools/list`, notifications and unknown tools must not claim slots. On partial staging failure dispose the temp directory. Finalize with the original catalog, export only projected `McpCall`s, keep the seal and stream count checks, and compare observable input/result pairs per tool without assuming concurrent completions arrive in order.
- [ ] **Switch identities:** Use `sha256(canonical({ mode: "ordered-v1", tools: catalog.tools }))` as the MCP contribution in both hashes. Exclude catalog provenance and playback progress; preserve non-MCP hash inputs byte for byte. `caseHash` still covers case-owned files. Keep historical results and public log rows readable, but don't resume a first-match record or rejudge an unverifiable old MCP run as equivalent to a current one. Keep the existing unhashed fallback for non-MCP cases.
- [ ] **Migrate shipped data:** Keep the two contracts in `examples/skills/demo/evals/mcp-mocks/mcp/tracker/`, select `./mcp/tracker`, and move its replies into the example `case.json`. Replace the 18 tool files in the two `test/target/cases/external-sources-*/mcp/` trees with **nine** schema-only files in `test/target/cases/_shared/mcp/{chat,tracker,wiki}/`. Each target case selects those three directories and owns its replies. Derive finite queues from the scenarios and all 16 target scripts, not the old rule order: e.g. list two chat authentication errors for `.retries`, not a catch-all. Retain guards for intended inputs and keep the original scoring checks. Update case descriptions that promise unlimited responses.
- [ ] **Migrate generated data:** Update `plantLookup` and `TOOL` in `src/testing/mcp.ts`, direct fixtures in `src/mcp*.test.ts` and `src/blinding-{path,sources}.test.ts`, and the tarball binary smoke in `src/package.test.ts`. The binary test must run against a schema-only file and `case.json` and assert two different outputs for two identical calls. Replace tests for “first match wins” with “only the head is checked”; preserve RPC, isolation, trust and archived-output assertions.
- [ ] **Run green:** `npm run docs:reference && npm run typecheck`, then `npx vitest run 'src/mcp' 'src/blinding' src/case-hash.test.ts src/rejudge-cases.test.ts src/commands/explain.test.ts src/docs/schema.test.ts src/package.test.ts --coverage.enabled=false`. All tests and the existing target score vectors must pass. Check that `rg -l '"responses"\s*:' examples/skills/demo/evals test/target/cases --glob '**/mcp/**/*.json'` returns no files.
- [ ] **Commit:** `feat!: migrate all MCP mocks to ordered per-case replies`.

## Task 4: Prove that moving a definition changes only the path

**Files:** Create `examples/skills/pipeline-status/evals/_shared/mcp/gitlab-user/get_pipeline.json`, `examples/skills/pipeline-status/evals/{poll,failed}/{case.json,prompt.md}` and `src/mcp-shared-run.test.ts`. Update `src/docs/examples.test.ts`, `docs/src/content/docs/guides/write-a-case.md` and `docs/design/mcp-mocks.md`. Regenerate the API reference from the `Case.mcp` type and JSDoc in `src/cases.ts`.

**Interfaces:** Exercise public `loadCases(casesDir)`, `scoreSubject(box, scoring)` and the existing `Harness.registerMcp` protocol. Both example cases reference `../_shared/mcp/gitlab-user` within the skill’s `evals/` folder.

- [ ] **Red:** Test `local and shared paths produce the same tool list and replies`. Plant the polling example with its server under `./mcp/gitlab-user`, then move it to `_shared` and change only `mcp`. Request `tools/list` via stdio against the staged registration; the fake harness does not list tools. Use its real stdio calls for the same `{project_id:"42", pipeline_id:"9201"}` across two turns. In each location and each of two repetitions assert:

  ```ts
  expect(listedTools).toEqual(["get_pipeline"]);
  expect(firstTwoStatuses).toEqual(["running", "success"]);
  expect(thirdAnswer).toEqual({ text: "no response matches", isError: true });
  expect(answersFromLog).toEqual(answersFromToolResults);
  expect(record.mcpProblems).toBeUndefined();
  ```

  Run the failure case concurrently against the same file: expect `failed`. Retry a polling attempt stopped after one call: expect `running` again. Interleave a call to a second unstubbed tool, `tools/list`, a notification and an unknown tool in a separate protocol test; none may advance the polling queue. Confirm both paths keep source files unchanged and out of the config/argv, and that editing a staged definition or reply script invalidates the run. Reuse `src/sandbox-run.test.ts`'s assertion that only `calls.log` is writable in the staged directory.

- [ ] **Run red:** `npx vitest run src/mcp-shared-run.test.ts --coverage.enabled=false`. Expect missing example cases before adding them.
- [ ] **Green:** Add the two example cases and register `pipeline-status` in `FEATURE_EXAMPLES`. Link to the actual case and contract files from the guide so the example tests load the referenced directories. Show how to migrate an old local file and how the standalone command reads the same replies. Mark the design implemented only after the tests pass; preserve its link target. Do not change the fake harness to keep a server alive between calls.
- [ ] **Verify:** `npm run docs:reference && npx vitest run src/mcp-shared-run.test.ts src/docs/examples.test.ts src/mcp-target.test.ts src/mcp-trust.test.ts src/sandbox-run.test.ts --coverage.enabled=false`, then `npm run build && npm run format:check && npm run lint && npm run typecheck && npm test && npm run knip && npm run lint:graph`. Expect passing real-process runs, no generated-reference drift and the existing coverage thresholds met. No live GitLab or model account is required.
- [ ] **Commit:** `docs: demonstrate local and shared MCP tools with the same replies`.
