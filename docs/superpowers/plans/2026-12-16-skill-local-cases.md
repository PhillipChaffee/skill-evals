# Skill-Local Cases Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Keep every eval case in its skill's `evals/` folder, find those folders in any `skills` folder of a project, give every case the ID `<skill>/<case>`, and delete held-out cases and project-level case folders.

**Architecture:** Subtract first. Delete held-out (the report, then its roots, variants and switch), then the project-level `evals/cases` folder. Next, move the test suite to the skill layout with no change in behavior. Then flip the one rule: every case root is a skill's `evals/` folder, and the skill's folder name prefixes its IDs. After that, replace the one-level skill search with a recursive search for `skills` folders, and hand the working tree's case-holding folders to subject loading so the agent's copy finds the same skills. Last, align the MCP guide with the pipeline-status example.

**Tech Stack:** TypeScript (ESM, Node `>=22`), Vitest, the repo's npm gates. No new dependencies.

**Spec:** [Skill-local cases: design](../specs/2026-12-16-skill-local-cases.md). Inventories with every PR-head line number, and a working prototype of Tasks 5 to 7, are in this session's scratch folder (they may be gone later): `/tmp/claude-0/s/094726828795/scratchpad/plan-research/{heldout,root-cases,discovery-and-docs}.md` and `.../plan-research/proto/` (`proto.diff` is its diff against the PR head).

## Global Constraints

- Branch `phillip/elegant-einstein-rku16k`, started from PR #8's head: `git checkout -B phillip/elegant-einstein-rku16k e6cf08d`. The spec and this plan are its first commit. Line numbers here are at `e6cf08d` and drift as tasks land; find code by the names given.
- Commit as Phillip Chaffee. Check `git config user.email` is `phillipdensmorechaffee@gmail.com` first. No Claude attribution, co-author trailer or session link in any commit. Push only to this branch. Open no pull request unless asked.
- No users, no migration. Add no compatibility switch, alias, deprecation warning or migration page. Each task that removes or changes user-visible behavior adds one `Breaking:` bullet under `## Unreleased` in `CHANGELOG.md`. Leave released entries alone.
- Never hand-edit generated files (`docs/src/content/docs/reference/*.md`, `schema/*.json`). Edit the source text, then run `npm run docs:reference`.
- Before each commit: `npm run format:check`, `npm run typecheck`, `npm run lint`, `npm run knip`, `npm test`. `npm test` includes `src/escapes.test.ts`, which rebuilds `dist/`. For changed Markdown also run `npx --yes markdownlint-cli2 <files>`. typos, lychee and the other tools of `run-gates.sh` run in CI.
- Prose in messages, docs and comments: short declarative sentences, no long dashes. A comment only for a non-obvious why.
- Out of bounds: the command checks' "held-out files" (`grader/`, `held-out.mjs`), historical docs (`docs/superpowers/**` other than this plan and its spec, `docs/editorial-review-*`), and the ID format of the public `loadCases(dir)`, which stays relative to `dir`.
- Live runs: Tasks 6 and 7 each end with one real Claude Code run, under $0.15 each.

## Review Focus

1. No case file reaches the agent in any layout. With cases in `.claude/skills/greet/evals` and `plugins/a/skills/greet/evals`, and with `.claude/skills` a link to `skills`, the subject's export holds `SKILL.md` but no `evals/` folder and no `prompt.md` (Task 6).
2. A git ref that lacks a skills folder the working tree has (`--a main`, where `main` predates `.claude/skills`) stops with a usage error that names the ref, before any run (Task 6).
3. A skill folder whose name cannot start a case ID (`.claude/skills/review@2/evals`) stops the command with a message naming that folder, not a raw error (Task 5).
4. The search stays fast in a big project. `list` in a project with 20,000 non-skill folders finishes in under 1 s warm (Task 6, a measured step, not a unit test).
5. A relative `--cases ../write/evals`, run from `skills/greet`, resolves against the current folder and keeps the prefix `write/` (Task 5).

---

## File map

| Area           | Files                                                                                                                                                                                                                                | Tasks   |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------- |
| Report         | `src/report/{trigger,json,html,markdown}.ts`, `src/select.ts` (`Coverage`)                                                                                                                                                           | 1       |
| Held-out cases | `src/{flags,flags-select,command-flags,cli,project,cases,case-meta,variants,select,case-roots,exclusions,approval,evaluate,probe,rejudge-plan,rejudge-results,rejudge-run,prepare}.ts`, `src/commands/{validate,rejudge,explain}.ts` | 2       |
| Case roots     | `src/{skill-cases,case-roots,discover,cases,select,project,resume}.ts`, `src/commands/{explain,suite,init}.ts`                                                                                                                       | 3, 5, 6 |
| Subject skills | `src/{subject-skills,subject,subject-variant,prepare,probe}.ts`, `src/commands/validate.ts`                                                                                                                                          | 6       |
| Test layout    | `src/testing/{sandbox,plant,setup,runs,target,mcp}.ts`, `test/target/cases/`, about 110 test files                                                                                                                                   | 4, 5    |
| MCP guide      | `docs/src/content/docs/guides/mock-an-mcp-tool.md`, `src/docs/quick-start.test.ts`, `examples/skills/pipeline-status/evals/`                                                                                                         | 7       |

---

### Task 1: Drop the held-out columns from the report

**Files:**

- Modify: `src/report/trigger.ts` (`TRIGGER_HEAD`, `TriggerRow`, the bucket at :88, the rows at :149-159, `gapText` at :174-184, the cells at :208-210), `src/report/json.ts:36-41`, `src/report/html.ts:180-181`, `src/report/markdown.ts:242-264`, `src/select.ts:229-262` (`Coverage`, `coverageOf`)
- Modify: `src/testing/roots.ts` (delete `misses`)
- Test: `src/heldout-table.test.ts`, `src/heldout.test.ts`, `src/heldout-roots.test.ts`, `src/select.test.ts`, `src/case-settings.test.ts`, `src/variants.test.ts`
- Docs: `docs/src/content/docs/guides/organise-a-suite.md` ("Count the coverage")

**Interfaces:**

- Produces: `TriggerRow { harness: string; skill: string; recall: TriggerCell; falseTrigger: TriggerCell }`. `Coverage { skill: string; cases: number; guards: number }`. Markdown headers `| skill | trigger recall | false-trigger rate |` and `| skill | cases | guards |`. The HTML heading reads "Trigger recall".

- [ ] **Step 1: Change the expected tables**

| Test                                                                                                                 | New expectation                                                                                                            |
| -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| heldout-table "a check without a skill counts for the targets of its case, and an invalid run counts for nothing"    | header `skill`, `trigger recall`, `false-trigger rate`; rows `["a", ONE_RUN, ONE_RUN]`, `["b", ONE_RUN, NO_RUNS]`          |
| heldout-roots "the json and html reports carry the trigger table, and summary.json does not"                         | `report.json` `trigger[0]` equals `{ harness, skill, recall: { value: 1, runs: 1 }, falseTrigger: { value: 1, runs: 1 } }` |
| heldout "the gap is n/a when held-out has no run"                                                                    | Rename "recall averages the trigger runs"; cells `[TWO_RUNS, NO_RUNS]`                                                     |
| heldout "false-trigger rate counts negative cases only"                                                              | Read the rate at index 1, not 3                                                                                            |
| select.test "a 400-case tree ... coverage table has a row per target"                                                | header `\| skill \| cases \| guards \|`; row regex `^\| skill-\d \| \d+ \| \d+ \|$`                                        |
| select.test "--targets is a switch of list only", case-settings "the report lists guard cases in their own table..." | rows `\| bro \| 2 \| 1 \|` and `\| magic-mode \| 1 \| 0 \|`                                                                |

Delete heldout-table "the gap has a sign, and a difference that rounds to nothing is 0.00", heldout "the gap column is dev minus held-out", and variants.test "held-out variants run only with --heldout, and results record where each case came from" and "a held-out variant of a guard case counts under guards, not held-out". Remove the imports they leave unused (`misses`, `gapText`, `tableRow`).

- [ ] **Step 2: Run the tests and see them fail**

Run: `npx vitest run src/heldout-table.test.ts src/heldout.test.ts src/heldout-roots.test.ts src/select.test.ts src/case-settings.test.ts src/variants.test.ts --coverage.enabled=false`
Expected: FAIL on the headers, the rows and the `report.json` row.

- [ ] **Step 3: Implement the two tables in `src/report/trigger.ts`, `src/report/markdown.ts` and `src/select.ts`**

Buckets become `"recall"` (trigger) and `"false"`. Delete `gapText`, `recallHeldout`, `gap`, `Coverage.dev` and `Coverage.heldout`. Reword the doc comments in `json.ts`, `html.ts` and `markdown.ts` that name the held-out prompts or the gap.

- [ ] **Step 4: Move the trigger table's description into the coverage guide**

In `organise-a-suite.md`, replace the coverage example (lines 104-112) with the three-column table. Add a "Trigger recall" subsection below it, made from `guides/held-out.md:46-63` without the held-out column, the gap and the sentence on held-out cases. Leave `held-out.md` for Task 2 to delete.

- [ ] **Step 5: Run the tests and the gates**

Run the Step 2 command, then the Global Constraints gates.
Expected: all pass.

- [ ] **Step 6: Commit**

```bash
git add -A src docs
git commit -m "refactor: drop the held-out columns from the trigger and coverage tables"
```

---

### Task 2: Delete held-out cases

**Files:**

- Flags and config: `src/flags-select.ts:39-45`, `src/flags.ts:59-66`, `src/command-flags.ts:4,14`, `src/cli.ts:106,170`, `src/project.ts:59,101-102,241,307-313,323-356`, `src/rejudge-run.ts:51-52`, `src/prepare.ts:56`, `src/docs/example-config.ts:10`, `src/docs/reference.ts:244`
- Cases and variants: `src/cases.ts:39-40,187,213,222,372-373,380,394,405-407,427-428`, `src/case-meta.ts:9-10,34`, `src/rejudge-results.ts:26`, `src/variants.ts:9,17-18,45-49,62,196`, `src/probe.ts:50`, `src/testing/trigger-eval.ts:30,34`
- Selection and roots: `src/select.ts:25-26,41-42,76,83,125-134,174,205,216-224`, `src/case-roots.ts:13-25,61-66,72,81-85,96,137`, `src/exclusions.ts:11-41`, `src/approval.ts:52,120-156`, `src/evaluate.ts:50-51,95-101,380`, `src/run-plan.ts:84`, `src/run-loop.ts:52`
- Commands: `src/commands/validate.ts:324,339-340`, `src/commands/rejudge.ts:99`, `src/rejudge-plan.ts:35-37,84`, `src/commands/explain.ts:32,43,168,191`
- Example: `examples/skills/demo/evals/variants/commit-help/case.json:20-21`
- Rename: `src/heldout.test.ts` to `src/case-roots.test.ts`, `src/heldout-fixes.test.ts` to `src/case-roots-fixes.test.ts`, `src/heldout-roots.test.ts` to `src/case-roots-commands.test.ts`, `src/heldout-table.test.ts` to `src/trigger-table.test.ts`
- Test: `src/case-hash.test.ts:8-14`, `src/docs/reference.test.ts:101,107-109`, `src/docs/schema.test.ts:99`, `src/variants.test.ts:82,123-133,175,187-189`, `src/mcp-case.test.ts:144`, `src/commands/explain.test.ts:139,144`, `src/applicability.test.ts:25`, `src/select.test.ts:184`, `src/case-settings.test.ts:141,156`, `src/skill-cases.test.ts:192`
- Docs: delete `docs/src/content/docs/guides/held-out.md`, its sidebar entry at `docs/astro.config.mjs:91`, and `organise-a-suite.md:156,160,162-173`. Regenerate the reference pages and schemas. `CHANGELOG.md`.

**Interfaces:**

- Consumes: Task 1's report types.
- Produces: `CaseRoot { dir: string; prefix?: string | null; skip?: string }` (Task 3 narrows it). `rootsOf(options: CaseLocations): CaseRoot[]`; `RootOptions` is gone. `withConfig` returns `Omit<Config, "cases"> & Omit<Options, "cases"> & CaseLocations`. `exclusionsOf` reads only `options.cases`. Gone from the public API: `Case.heldout`, `CaseMeta.heldout`, `Variant.heldout`, `LoadOptions.heldout`, `EvaluateOptions.heldout`, `EvaluateOptions.heldoutCases`, `heldoutDirs` in `approve`'s argument, `Selection.heldout`, `SelectionOptions.heldout`.

- [ ] **Step 1: Write the failing tests**

In `src/case-roots-commands.test.ts` (after the `git mv` renames):

| Test                                    | Assertions                                                                                                                                                                 |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "the held-out flags are gone"           | `list --heldout` and `list --heldout-cases x` each exit 2 with stderr matching `/Unknown option '--heldout/`                                                               |
| "a config with heldoutCases is refused" | config `{ "heldoutCases": "x" }`; `list` exits 2; stderr contains `unknown key "heldoutCases"`                                                                             |
| "a variant with heldout is refused"     | variant `{ "id": "v", "promptAppend": "x", "heldout": true }`; `validate` exits non-zero, and its output (stdout or stderr) contains `unknown key "heldout" for a variant` |

Re-pin `src/case-hash.test.ts` "a single-prompt case keeps the case hash and run key it had before turns": caseHash `5edc22f9a89f5538415b09744528f0c32f49bb8ed9cf0de66dbb02c8112977a4`, runKey `8f6530455ff59ee6893f12cb9e00e76243d32364de6d1e049c61ebabeaaeb693` (measured without `heldout` on the loaded case). Rename the test "a single-prompt case keeps a pinned case hash and run key" and rewrite its comment to say why the values are pinned. Set `explain.test` "explain lists the variants of a case..." to expect the heading `## vary@secret`. Set the approval test (`trigger-table.test.ts`, formerly "the approval prompt names every root, and shows a held-out root with its own flag") to two `--cases` roots and the hint `skill-evals list --cases <dev> --cases <held> --show-prompts`, and rename it "the approval prompt names every root".

- [ ] **Step 2: Run the tests and see them fail**

Run: `npx vitest run src/case-roots-commands.test.ts src/case-hash.test.ts src/commands/explain.test.ts src/trigger-table.test.ts --coverage.enabled=false`
Expected: FAIL. The flags are accepted, the hashes differ, the heading ends in "(held out)".

- [ ] **Step 3: Delete the held-out roots, then the variants and the switch**

Work in the file-map order and let `npm run typecheck` find each remaining reader. `--heldout-cases`, `heldoutCases` and `CaseRoot.heldout` go first, then `--heldout`, the `Selection` field and `Case.heldout`. Then the forcing in `validate`, `rejudge` and `rejudge-plan`, which becomes the plain selection. `selectCases` loses its filter and its "held-out variants run only with --heldout" hint. The overlap error ends "so a case would be found twice; name directories that are apart". `approval.ts` builds its hint from `--cases` alone. Remove the `heldout` line from `commit-help/case.json` in this step, because `schema.test.ts` validates every example against the regenerated schema.

- [ ] **Step 4: Rewrite the kept tests without held-out**

The renamed files keep every test of plain multi-root loading and of the trigger table. Rewrite each one to use two `--cases` roots. Delete the tests that exist only for held-out: "a held-out variant is skipped without --heldout", "a held-out root is skipped without --heldout, and its ids are prefixed", "a held-out root that is or contains the subject is a usage error", "validate checks a held-out root whether or not --heldout is given", and `skill-cases.test` "a skill's held-out and ordinary cases keep separate IDs". Rewrite `case-roots-fixes` "validate lints held-out variants and roots..." as "validate lints every variant and every root", with `held` as a second `--cases`. In `src/docs/reference.test.ts`, drop the `skills/greet/heldout/_notes.md` file and expect `- hello: 1 checks`.

- [ ] **Step 5: Delete the guide and regenerate the reference**

Delete `guides/held-out.md`, its sidebar entry and the `organise-a-suite.md` lines named in Files. Run `npm run docs:reference`. Check: `grep -rniE "heldout|held-out|held out" src docs/src examples schema` lists only the command checks' grader files (`case-dirs.ts`, `session.ts`, `command.ts`, `session-attempt.ts`, `testing/{outcome,rejudge,graded}.ts`, `safety.md`, `case-files.md`, `examples/skills/demo/evals/command/`, `command-run.test.ts`, `judge-confine.test.ts`, `target-routing-history-red.test.ts`, `mcp-catalog.test.ts`).

- [ ] **Step 6: Run the tests and the gates**

Run the Step 2 command, then the gates.
Expected: all pass.

- [ ] **Step 7: Add the changelog bullet and commit**

Bullet: "Breaking: held-out cases are gone: `--heldout`, `--heldout-cases`, the config key `heldoutCases`, the variant key `heldout`, the held-out guide, and the held-out and gap columns of the trigger table. The coverage table shows `cases` and `guards`. Case hashes change, so `--resume` reruns cases recorded by earlier versions."

```bash
git add -A
git commit -m "refactor!: delete held-out cases"
```

---

### Task 3: Delete the project-level cases folder

**Files:**

- Modify: `src/skill-cases.ts:28-29,36-46,69-70` (`projectCases`, the legacy branch of `discoverCases`, the legacy fallback of `initTarget`), `src/case-roots.ts:15-18,77-82,92` (`skip`, `prefix: null`), `src/discover.ts:45-105` (the `skip` option), `src/cases.ts:368-414` (`LoadOptions.skip`), `src/select.ts:199-206`, `src/commands/explain.ts:35-61`
- Test: `src/skill-cases.test.ts`, `src/commands/explain.test.ts`, `src/evaluate.test.ts:16-17,99`, `src/subject.test.ts:109-131`, `src/capabilities-check.test.ts:10,24,37`, `src/copy.test.ts:16,24,35`, `src/project.test.ts` ("list shows the harnesses...")
- `CHANGELOG.md`

**Interfaces:**

- Consumes: Task 2's `CaseRoot`.
- Produces: `CaseRoot { dir: string; prefix?: string }`. `LoadOptions` keeps `prefix?: string` and loses `skip`. `discover(dir, prefix, { onError })`.

- [ ] **Step 1: Write the failing test**

In `src/skill-cases.test.ts`, "a project-level evals/cases folder is not read": plant `evals/cases/hello/{prompt.md,case.json}`, `skills/greet/SKILL.md` and `skills/greet/evals/morning/{prompt.md,case.json}`. `list` prints `greet/morning` and no `hello`. With only `evals/cases/hello`, `list` exits 0 and prints `No cases found`.

- [ ] **Step 2: Run it and see it fail**

Run: `npx vitest run src/skill-cases.test.ts --coverage.enabled=false`
Expected: FAIL, because `hello` is listed.

- [ ] **Step 3: Delete the legacy root and its `skip` plumbing**

Explicit roots keep their current prefix rules (none for one root, basename for several) until Task 5.

- [ ] **Step 4: Move the legacy tests to skill folders**

Delete `skill-cases.test` "a standalone skill...", "an existing case cannot silently shadow..." and "init can extend an existing project suite...". Rewrite "skill IDs stay stable..." and "local and existing suites... MCP" without the legacy folder. Move every other test in Files from `evals/cases/<id>` to `skills/<x>/evals/<id>`, and expect `<x>/<id>`.

- [ ] **Step 5: Run the tests and the gates**

Run: `npx vitest run src/skill-cases.test.ts src/commands/explain.test.ts src/evaluate.test.ts src/subject.test.ts src/capabilities-check.test.ts src/copy.test.ts src/project.test.ts --coverage.enabled=false`, then the gates.
Expected: all pass.

- [ ] **Step 6: Add the changelog bullet and commit**

Bullet: "Breaking: a project-level `evals/cases` folder is no longer read. Keep each case in its skill's `evals/` folder."

```bash
git add -A
git commit -m "refactor!: delete the project-level cases folder"
```

---

### Task 4: Move the test suite to the skill layout

Behavior does not change in this task. Under the rules still in force, one explicit `--cases` folder gives unprefixed IDs. So moving `cases/<id>` to `cases/evals/<id>` must leave every expected ID as it is.

**Files:**

- Modify: `src/testing/sandbox.ts` (`write`), `src/testing/plant.ts` (new `evalsOf`), `src/testing/{setup,budget,runs,mcp,target,blinding,delta,graded,history-case,judged,limits,rejudge,rules,turns-run,variants}.ts`
- Move: `test/target/cases/*` to `test/target/cases/evals/`, and create `test/target/cases/SKILL.md`
- Modify: `src/testing/target.ts:10,105-117`, `src/target-cases.test.ts:10,195`, `src/compat.test.ts:9,41-42,127-132`, `.typos.toml:29`
- Modify: the test files the codemod rewrites (about 110)

**Interfaces:**

- Produces: `Sandbox.write(relative, content)` also writes `<folder>/SKILL.md` when `relative` passes through `<folder>/evals/` and that file is missing. Its content is `---\nname: <basename of folder>\ndescription: A test skill.\n---\n`. Only the first `evals` part counts. `evalsOf(box: Sandbox, skill = "cases"): string` writes the same stub and returns `<box.root>/<skill>/evals`. In `src/testing/target.ts`, `CASES = path.join(TARGET, "cases", "evals")`, and `quickCases` builds `<tmp>/cases/SKILL.md` plus `<tmp>/cases/evals/<name>` and returns the `evals` path.

- [ ] **Step 1: Write the failing test of the sandbox rule**

Create `src/testing/sandbox.test.ts` with "writing a case plants its skill": after `box.write("cases/evals/a/prompt.md", "x")`, `cases/SKILL.md` exists and starts with `---\nname: cases\n`. After `box.write("skills/greet/SKILL.md", "mine")` and then `box.write("skills/greet/evals/b/prompt.md", "x")`, `skills/greet/SKILL.md` still reads `mine`. After `box.write("notes/a.md", "x")`, no `SKILL.md` exists anywhere.

- [ ] **Step 2: Run it and see it fail**

Run: `npx vitest run src/testing/sandbox.test.ts --coverage.enabled=false`
Expected: FAIL, because `cases/SKILL.md` is missing.

- [ ] **Step 3: Implement the rule in `Sandbox.write` and add `evalsOf`**

Say in `write`'s doc comment why the stub exists: a case lives only beside a skill.

- [ ] **Step 4: Write and run the codemod**

Write it as a scratch script, not a repo file. Run it over the test files and `src/testing/` helpers that pass `--cases`, write a config `cases`, or call `rootsOf`, `withConfig` or `evaluate({ cases })`. Leave out the four renamed `case-roots*`/`trigger-table` files, which use several roots, and the tests that only call `loadCases`. Rules, for the folder names `cases` and `suite`:

| Before                                                               | After                                                              |
| -------------------------------------------------------------------- | ------------------------------------------------------------------ |
| a quoted path starting `cases/` or `suite/` (not already `…/evals/`) | `cases/evals/`, `suite/evals/`                                     |
| `${box.root}/cases/`, `${root}/suite/`                               | `${box.root}/cases/evals/`, `${root}/suite/evals/`                 |
| `join(box.root, "cases")`, `join(root, "suite")`                     | `join(box.root, "cases", "evals")`, `join(root, "suite", "evals")` |
| `"--cases", "cases"` and `"--cases", "suite"`                        | `"--cases", "cases/evals"`, `"--cases", "suite/evals"`             |
| `writeCase(box, "cases")`, `cases: "suite"`                          | `writeCase(box, "cases/evals")`, `cases: "suite/evals"`            |

Put the codemod's rules and its command in the commit message body, so a reviewer can rerun it.

- [ ] **Step 5: Move the target corpus**

Run `git mv` on each case folder and on `_shared` into `test/target/cases/evals/`. Create `test/target/cases/SKILL.md`. Its frontmatter names `cases`, and its one body line says it is the corpus of the target tests. Update `target.ts`, the comment and the test title in `target-cases.test.ts`, the compat copy (into `evalsOf(box)`), and the path in `.typos.toml:29`.

- [ ] **Step 6: Run the whole suite**

Run: `npm test`
Expected: PASS. Every failure here is a layout the codemod missed, such as an inline `fs.writeFileSync` or the helper at `src/testing/mcp.ts:114`. Fix those by hand. Then check that no expected ID changed: every added line in the changed test files mentions `evals`, so `git diff -U0 -- '*.test.ts' ':!src/testing/sandbox.test.ts' | grep '^+[^+]' | grep -v evals` prints nothing.

- [ ] **Step 7: Run the gates and commit**

```bash
git add -A
git commit -m "test: keep every test case in a skill's evals folder"
```

---

### Task 5: Make every case root a skill's evals folder

This is decision 4. A case ID is always `<skill>/<case>`, and `--cases` and the config `cases` take only skills' `evals/` folders.

**Files:**

- Modify: `src/skill-cases.ts` (`CaseLocations`, new `skillCases` and `skillOf`, `discoverCases`, `initTarget`), `src/project.ts:99-100,321-361`, `src/case-roots.ts` (`CaseRoot`, `rootsOf`, both messages, delete `prefixOf`), `src/select.ts:201-204`, `src/commands/explain.ts:41,53-55`, `src/commands/suite.ts:68`, `src/approval.ts:125`, `src/discover.ts:82`, `src/resume.ts:35-37`, `src/flags.ts:52-58`, `src/evaluate.ts:48`, `src/docs/reference.ts:244`
- Test: new tests in `src/skill-cases.test.ts`. Helper defaults in `src/testing/{setup,runs,target}.ts`. Expected IDs in every failing test. Rewrites of `src/commands/init.test.ts:22-53,164-185`, `src/project.test.ts:115-136`, `src/validation.test.ts:122`, `src/docs/reference.test.ts:86-110`, `src/case-roots-commands.test.ts` ("init writes to the first root") and `src/case-roots-fixes.test.ts` ("--resume warns once when a second root changes the ids...").
- Docs: `docs/src/content/docs/agents/verify-on-your-machine.md:117,133`, `CHANGELOG.md`

**Interfaces:**

- Consumes: Task 3's root shape and Task 4's layout.
- Produces:

```ts
// src/skill-cases.ts
export type CasesFrom = "flag" | "config" | "search";
export interface CaseLocations {
  cases: string[];
  casesFrom: CasesFrom;
}
/** Returns dirs unchanged. Throws UsageError unless each is named evals and its parent holds SKILL.md. */
export function skillCases(dirs: string[], from: string): string[];
export const skillOf = (casesDir: string): string =>
  path.basename(path.dirname(casesDir));
export function discoverCases(root: string): string[];
// src/case-roots.ts
export interface CaseRoot {
  dir: string;
  prefix: string;
}
export function rootsOf(options: Pick<CaseLocations, "cases">): CaseRoot[];
```

`withConfig` validates at the boundary: `--cases` gives `skillCases(absolute(set.cases, project.cwd), "--cases")` with `casesFrom: "flag"`. The config gives `skillCases(listOf(config.cases), 'skill-evals.config.json "cases"')` with `"config"`. Otherwise it returns `discoverCases(project.root)` with `"search"`. `rootsOf` sets `prefix: skillOf(dir)` and drops the early return for one root. `suite.ts` sets `automatic: configured.casesFrom !== "flag"`. `initTarget` takes its candidates from the search (`"search"`) or from `options.cases` named by `skillOf`. The `skillNames` branch and the "empty list" error go.

Messages, word for word:

| Where                                   | Text                                                                                                                                                                                                     |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `skillCases`                            | `${from}: ${dir} is not a skill's evals folder; name the evals/ folder beside a skill's SKILL.md, such as skills/greet/evals`                                                                            |
| `rootsOf`, same name                    | `two skills named "${name}" have cases, ${skillA} and ${skillB}, so their case ids would clash; rename one skill folder, or choose one with --cases <skill>/evals or the config key cases`               |
| `rootsOf`, bad name                     | `the skill folder ${skill} starts every case id with its name, and ${problem}; rename the skill folder`                                                                                                  |
| `discover.ts:82`                        | `cannot read the evals folder ${dir} (${code}); create a case in it with skill-evals init <skill>/<case>`                                                                                                |
| `--cases` description                   | `Use only these skills' evals/ folders, in place of every skill in the project. Repeat the flag or separate folders with commas. A case ID always starts with its skill's folder name.`                  |
| `Config.cases` doc                      | `Skills' evals/ folders to use in place of automatic discovery, one path or a list. Each must sit beside a SKILL.md. Default: the evals/ folder of every skill.`                                         |
| `EvaluateOptions.cases` doc             | ``Only these skills' `evals/` folders, one or a list, in place of automatic discovery. A case ID always starts with the skill's folder name: `skills/greet/evals/morning/` has the ID `greet/morning`.`` |
| `reference.ts:244`, its second sentence | ``Setting `cases` replaces automatic discovery: it takes one path or a list of paths relative to the project root, and each must be a skill's `evals/` folder.``                                         |
| `resume.ts:35-37` doc                   | `Warns once when the earlier command's runs name cases that this command does not select, such as the cases of a skill this command leaves out.`                                                         |

- [ ] **Step 1: Write the failing tests**

In `src/skill-cases.test.ts`:

| Test                                                                      | Assertions                                                                                                                                                                                                                        |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "--cases takes only a skill's evals folder"                               | `list --cases skills/greet` exits 2, stderr starts with `--cases:` and contains `is not a skill's evals folder`. The same for `--cases loose/evals`, whose case is written with `fs` so that `Sandbox.write` plants no `SKILL.md` |
| "the config's cases takes only a skill's evals folder"                    | config `{ "cases": "custom" }`; `list` exits 2; stderr contains `skill-evals.config.json "cases"`                                                                                                                                 |
| "one explicit skill keeps its prefix"                                     | `list --cases skills/greet/evals` prints `greet/morning`; config `{ "cases": "skills/greet/evals" }` prints the same                                                                                                              |
| "skills can be passed together"                                           | `list --cases .claude/skills/greet/evals,skills/write/evals` prints `greet/morning` and `write/morning`                                                                                                                           |
| "two skills of one name are refused"                                      | `--cases a/skills/greet/evals,b/skills/greet/evals` exits 2; stderr contains `two skills named "greet" have cases` and both skill folders                                                                                         |
| "a skill name that cannot start an id is refused" (Review Focus 3)        | `--cases .claude/skills/review@2/evals` exits 2; stderr contains `the skill folder` and `review@2`                                                                                                                                |
| "a relative --cases resolves against the current folder" (Review Focus 5) | cwd `skills/greet`, `list --cases ../write/evals` prints `write/morning`                                                                                                                                                          |

- [ ] **Step 2: Run them and see them fail**

Run: `npx vitest run src/skill-cases.test.ts --coverage.enabled=false`
Expected: FAIL. The bad folders are accepted, and the single explicit root is unprefixed.

- [ ] **Step 3: Implement the signatures in Interfaces, with the messages above**

Then run `npm run docs:reference`.

- [ ] **Step 4: Move the helpers' default IDs**

`setup.go` and `setup.printed` default to `cases/restate`. `runs.scoreSubject` and `target.runWith` pass `--case cases/<name>`. Export `idOf(name: string): string` (`cases/${name}`) from `src/testing/target.ts`, and use it in `target-ablation.test.ts:28,110` and `target-cases.test.ts:260`.

- [ ] **Step 5: Update the expected IDs, file by file**

Run `npx vitest run --reporter=json --outputFile=<scratch>/fail.json --coverage.enabled=false` and group the failures by file. Each remaining failure should be an ID (`restate` to `cases/restate`, `alpha` to `suite/alpha`), an output path (`claude-code/restate/` to `claude-code/cases/restate/`), a `--case` glob, or a noise file's `caseIds`/`perCase` key. Any other failure is a bug in Step 3, not a test to edit. Rewrite the tests named in Files to plant a `SKILL.md` beside their `evals/`. In the verify page, write the output as `run/<h>/greet/<case>/` and the loop as `for c in "$run"/greet/*/; do`.

- [ ] **Step 6: Run the whole suite and the gates**

Run: `npm test`, then the gates.
Expected: PASS.

- [ ] **Step 7: Add the changelog bullet and commit**

Bullet: "Breaking: every case ID starts with its skill's folder name, also with `--cases`. `--cases` and the config key `cases` take only skills' `evals/` folders."

```bash
git add -A
git commit -m "feat!: make every case root a skill's evals folder"
```

---

### Task 6: Find cases in every skills folder

This is decision 3. The search below replaces `skillFolders` for both jobs. Job 1 finds the cases. Job 2 picks the agent's skills from each subject's export, which has no `evals/`.

**Files:**

- Modify: `src/subject-skills.ts` (rewrite), `src/skill-cases.ts` (`searchSkillsFolders`, `discoverCases`, `caseSkillsFolders`, `initTarget`), `src/subject.ts:199-208,283-377`, `src/subject-variant.ts:18-28,63`, `src/prepare.ts:331-340`, `src/probe.ts:255-273`, `src/commands/validate.ts:350-358`, `src/select.ts:10-11` (`NO_CASES`), `src/cli.ts:133`, `src/flags.ts:57`, `src/docs/reference.ts:244`
- Create: `src/skill-discovery.test.ts`
- Test: `src/subject.test.ts`, `src/capabilities-check.test.ts`, `src/skill-cases.test.ts`, `src/commands/init.test.ts:16-20` (`withSkill`)
- Docs: `docs/src/content/docs/guides/organise-a-suite.md:30,39`, `docs/src/content/docs/concepts/subjects.md:20`, `README.md:12`, `docs/src/content/docs/index.md:8`, `CHANGELOG.md`

**Interfaces:**

- Consumes: Task 5's `CaseLocations`, `skillOf` and `discoverCases(root): string[]`.
- Produces:

```ts
// src/subject-skills.ts (skillFolders is deleted)
export const hasSkillFile: (dir: string) => boolean;
/** The skills directly in one folder, in name order; a link or a missing folder holds none. */
export function skillsIn(folder: string): [name: string, dir: string][];
export interface SkillsLookup {
  ownName: string;
  shown: string;
  folders: readonly string[];
}
/** dir's own SKILL.md, then the skills of ".", "skills" and each of lookup.folders, deduplicated by path. */
export function findSkills(
  dir: string,
  lookup: SkillsLookup,
): Record<string, string>;
// src/skill-cases.ts
/** The project folder, then every folder named skills below it, in path order (rules in the spec, "The search"). */
export function searchSkillsFolders(root: string): string[];
/** The real path of each case root's skills folder (dirname of the realpath of the skill), once each. */
export function caseSkillsFolders(cases: readonly string[]): string[];
// src/subject.ts
interface SubjectScope {
  /* existing fields */ skillsFolders?: readonly string[];
}
// src/subject-variant.ts
interface Variant {
  /* existing fields */ folders: readonly string[];
}
```

- `discoverCases(root)` returns the `evals/` folder (a real directory, by `lstat`) of each skill in `searchSkillsFolders(root).flatMap(skillsIn)`. A `SKILL.md` at the project root is not a skill for cases or init.
- `resolveSubject` computes `folders` once, after locating the source. These are the `scope.skillsFolders` inside `source.dir`, relative to it, tested with the `leaves` rule of `exclusions.ts:73-76`. It passes them to `applyOptions` and `contentOf`. `prepare.ts`, `probe.ts` and `validate.ts` set `skillsFolders: caseSkillsFolders(options.cases)`.
- `probe.ts:272-273` catches the `UsageError` of `rootsOf` and passes its message as the host line's reason, so `check` never exits 2 after running the harnesses.
- Sort directory entries by name at every level. Cache nothing between calls: tests reuse one process across sandboxes.
- `initTarget` picks the skills whose name starts the ID. With several, it keeps the one with `evals/`. With none or more than one left, it stops.

Messages, word for word:

| Where                                  | Text                                                                                                                                                                                                                                                                                                                                  |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NO_CASES`                             | `No cases found. A case is a folder in the evals/ folder beside a skill's SKILL.md, such as .claude/skills/greet/evals/morning/ or skills/greet/evals/morning/. skill-evals searches the whole project for folders named skills, and for skill folders at its top. Create a case with: skill-evals init greet/morning --kind outcome` |
| init, no skill                         | `init found no skill. Create one in a folder named skills, such as .claude/skills/greet/SKILL.md or skills/greet/SKILL.md, then run skill-evals init greet/morning --kind outcome`                                                                                                                                                    |
| init, ambiguous                        | `init found more than one skill named "${name}": ${dirA}, ${dirB}; pass --cases <one of them>/evals to choose`                                                                                                                                                                                                                        |
| `contentOf`, no skills                 | `${flag}: no skills found in ${spec}; it needs its own SKILL.md, <name>/SKILL.md, skills/<name>/SKILL.md, a skill with cases in a folder named skills, or a plugin manifest`                                                                                                                                                          |
| `findSkills`, same name                | `${shown} holds two skills named "${name}": ${relA} and ${relB}; rename one, or leave one out with the config key subjectExclude`                                                                                                                                                                                                     |
| `--cases` default                      | `the evals/ folder of every skill in a folder named skills`                                                                                                                                                                                                                                                                           |
| `reference.ts:244`, its first sentence | ``By default, the CLI searches the project for folders named `skills` and reads the `evals/` folder of each skill in them.``                                                                                                                                                                                                          |
| `init` description (`cli.ts:133`)      | `...writes prompt.md and case.json in the evals/morning/ folder of the skill greet, wherever it is, such as skills/greet/ or .claude/skills/greet/. ...` (keep the rest)                                                                                                                                                              |

- [ ] **Step 1: Write the failing tests**

Create `src/skill-discovery.test.ts`. Each test runs the CLI through the sandbox (in process, as the other command tests do) in a fresh git repo. Its `main` commit holds the skill without cases, and the working tree adds the case. The prototype's `proto/src/skill-discovery.test.ts` has all of them except the Review Focus row.

| Test                                                                                                                                                   | Assertions                                                                                                                                                                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `test.each` over `skills`, `.claude/skills`, `.cursor/skills`, `.agents/skills`, `.opencode/skills`, `plugins/a/skills`, `packages/web/.claude/skills` | `list` from `.`, from `<folder>` and from `<folder>/greet/evals/morning` gives exactly `["greet/morning"]`. `validate` reports `skills of the subject: greet`. `plan --reps 1` exits 0 with `Cases: 1 loaded`                        |
| A skill at the project top (`greet/SKILL.md`)                                                                                                          | `["greet/morning"]`; subject skills `greet`                                                                                                                                                                                          |
| `.claude/skills` a link to `../skills`, and the reverse                                                                                                | found once; subject skills `greet`                                                                                                                                                                                                   |
| `.claude/skills/greet` a link to `../../skills/greet`                                                                                                  | found once; subject skills `greet`                                                                                                                                                                                                   |
| `skills/greet` (cases), `skills/helper`, `test/fixtures/skills/greet` and `docs/skills/sample` (no cases)                                              | `["greet/morning"]`; subject skills exactly `greet, helper`; `plan` exits 0                                                                                                                                                          |
| A skill inside a case's `workspace/skills/other` with a broken `evals/`                                                                                | `["greet/morning"]`; subject skills `greet`                                                                                                                                                                                          |
| `examples/skills/greet` and `test/real/skills/greet`, both with cases                                                                                  | `list` exits 2; stderr contains `two skills named "greet" have cases` and both folders; `list --cases examples/skills/greet/evals` gives `["greet/morning"]`                                                                         |
| `init` at the top and deep                                                                                                                             | `init greet/morning` writes `skills/greet/evals/morning/case.json`. `init deploy/first` from `packages/web` writes `packages/web/.claude/skills/deploy/evals/first/case.json`. `list` then gives `["deploy/first", "greet/morning"]` |
| `init` with `skills/greet` and `test/fixtures/skills/greet`, neither with cases                                                                        | exits 2 with `more than one skill named "greet"` and writes nothing. With `--cases skills/greet/evals` it works. Once `skills/greet/evals` exists, plain `init greet/two` picks it                                                   |
| Only `.claude/skills/greet/SKILL.md`                                                                                                                   | `list` exits 0 and prints `No cases found`                                                                                                                                                                                           |
| A nested checkout: `git worktree add .claude/worktrees/side main`, the same skill with cases inside                                                    | `list` gives `["greet/morning"]` from the root and from inside the worktree                                                                                                                                                          |
| Review Focus 2: `main` predates `.claude/skills`; the working tree adds `.claude/skills/greet` with a case                                             | `plan --a main` exits 2 before any run; stderr names `--a main` and `no skills found`                                                                                                                                                |

Also add: in `src/subject.test.ts`, "a subject also loads the skills of each folder with cases that lies inside it, also under a skills option". With `skillsFolders` `[.claude/skills, skills, ../elsewhere/skills]`, `resolveSubject(".")` gives `["greet", "helper", "write"]`, `".:skills=only:greet"` gives `["greet"]`, and `".claude/skills"` gives `["greet", "helper"]`. Dispose every subject. Also in `src/subject.test.ts`, "the agent's copy holds no case in any layout" (Review Focus 1): for cases in `.claude/skills/greet/evals` and `plugins/a/skills/greet2/evals`, and again with `.claude/skills` a link to `skills`, resolve `"."` with `skillsFolders: caseSkillsFolders(discoverCases(root))`. The subject's skills include `greet`. No path below its `exported` folder has an `evals` part, and no file there is named `prompt.md` or `case.json`. In `src/capabilities-check.test.ts`, "check reports a case clash in the host line": two `greet` skills with cases; `check --harness claude-code --subject test/real/skills` exits 0 and prints `Host capabilities`.

- [ ] **Step 2: Run them and see them fail**

Run: `npx vitest run src/skill-discovery.test.ts src/subject.test.ts src/capabilities-check.test.ts --coverage.enabled=false`
Expected: FAIL for the six folders other than `skills`, the reverse link, the clash, both init tests, the nested checkout, Review Focus 2, the two new subject tests and the check test. The guard rows pass.

- [ ] **Step 3: Implement the signatures in Interfaces, with the messages above**

- [ ] **Step 4: Update the existing tests**

Only the tests that treat a `SKILL.md` at the project root as a skill for cases or init should fail. In `init.test.ts`, make `withSkill()` plant `skills/commit/SKILL.md` and write the cases under `skills/commit/evals/`. The `init <id>` arguments stay. Any other failure is a bug in Step 3, not a test to edit.

- [ ] **Step 5: Run the tests, the suite and the gates**

Run the Step 2 command, then `npm test` and the gates.
Expected: PASS.

- [ ] **Step 6: Measure the search (Review Focus 4)**

Run `npm run build`. In a scratch git repo, create 20,000 empty folders under `build/` and one skill with a case. Run `time node <repo>/dist/bin.js list` three times.
Expected: the warm runs take under 1 s. If not, record the time in the commit body and raise it with the user. Do not add a cache.

- [ ] **Step 7: Prove it with a real Claude Code run**

In a scratch git repo, commit `.claude/skills/greet/SKILL.md` on `main`. Change its wording in the working tree, and add `.claude/skills/greet/evals/morning` with a `skill_loaded` check on `greet`. From `.claude/skills/greet`, run `node <repo>/dist/bin.js score --a main --b . --harness claude-code --model sonnet --reps 1 --out <scratch>/live`.
Expected: `greet/morning` on both sides, `skill_loaded` passing on both, each side answering in its own wording, and a cost under $0.15.

- [ ] **Step 8: Update the docs, add the changelog bullet and commit**

`organise-a-suite.md:30`: say where the search looks (the folder names in the spec), that it starts at the git top folder so every folder of a project finds the same cases, what it skips, and that two skills of one name cannot both have cases. Then add the `--cases` sentence. `organise-a-suite.md:39`: add "It also gets the other skills of each folder that holds cases." `subjects.md:20`: list the subject's skills as in the spec. `README.md:12` and `index.md:8`: add ", in `skills/`, `.claude/skills/`, `.cursor/skills/` or any other folder named `skills`". CHANGELOG bullet: "The CLI finds cases in every folder named `skills` in the project (`skills/`, `.claude/skills/`, `.cursor/skills/`, `plugins/<name>/skills/` and more), from any folder of a Git repository."

```bash
git add -A
git commit -m "feat: find cases in every skills folder of the project"
```

---

### Task 7: Align the MCP guide and the pipeline-status example

These are decisions 5 and 6. The task also fixes review nit 8, where the test wrote the guide's directory tree as the prompt.

**Files:**

- Modify: `docs/src/content/docs/guides/mock-an-mcp-tool.md:96,125,156`, `src/docs/quick-start.test.ts:85-87,98,103`
- Delete: `examples/skills/pipeline-status/evals/poll/check.md`, `examples/skills/pipeline-status/evals/poll/recheck.md`
- Create: `examples/skills/pipeline-status/evals/poll/prompt.md`
- Modify: `examples/skills/pipeline-status/evals/poll/case.json`, `examples/skills/pipeline-status/evals/failed/{prompt.md,case.json}`, `CHANGELOG.md`

**Interfaces:**

- Consumes: nothing from earlier tasks. It can run at any point.

- [ ] **Step 1: Write the failing test**

In `src/docs/quick-start.test.ts`, the pipeline rows answer `Success.` (poll) and `Failed.` (failed), both still `1.00`. The prompt comes from `example(pipeline, "text", 1)`. The script matches `{ prompt: "Use the pipeline-status skill" }`. Rows for `running` (0.00) and `success` on `failed` (0.50) stay.

- [ ] **Step 2: Run it and see it fail**

Run: `npx vitest run src/docs/quick-start.test.ts --coverage.enabled=false`
Expected: FAIL on the two answer rows.

- [ ] **Step 3: Change the guide's checks**

Line 96 becomes `{ "type": "output_matches", "pattern": "\\bsuccess\\b", "flags": "i" }`. Line 125 becomes the same with `failed`. Line 156 becomes:

```markdown
The repository has both cases: [`poll`](https://github.com/PhillipChaffee/skill-evals/blob/main/examples/skills/pipeline-status/evals/poll/case.json) and [`failed`](https://github.com/PhillipChaffee/skill-evals/blob/main/examples/skills/pipeline-status/evals/failed/case.json). Each also has a `skill_loaded` check, so a run that answers without the skill scores lower.
```

- [ ] **Step 4: Make the example the guide's finished version**

Both `prompt.md` files read `Use the pipeline-status skill to check pipeline 9201 in project 42.`. Each `case.json` is the guide's JSON block for that case, with `{ "type": "skill_loaded", "skill": "pipeline-status" }` as its first check. `poll` has two `{"status":...}` replies and checks for `min: 2` calls, the last output and `\bsuccess\b`. `failed` has `"guard": true`, one reply, and checks the tool output and `\bfailed\b`. Drop `description`, `tags`, `timeoutSeconds` and `inputMatches`. The prototype holds both files.

- [ ] **Step 5: Run the docs tests and the gates**

Run: `npx vitest run src/docs/ --coverage.enabled=false`, then `npm run build && node dist/bin.js validate --cases examples/skills/pipeline-status/evals --subject examples/skills/pipeline-status`, then the gates.
Expected: PASS, and `2 cases, 0 problems, 0 warnings`.

- [ ] **Step 6: Prove it with a real Claude Code run**

Run: `node dist/bin.js score --cases examples/skills/pipeline-status/evals --subject examples/skills/pipeline-status --harness claude-code --model sonnet --reps 1 --out <scratch>/pipeline`
Expected: `pipeline-status/poll` and `pipeline-status/failed` both score 1.00 with `skill_loaded` passing, for under $0.15. Earlier the guide's prompts used the skill in 10 of 10 runs.

- [ ] **Step 7: Add the changelog bullet and commit**

Bullet: "The MCP guide's answer checks accept `Failed.` and `Success.`, and the pipeline-status example now matches the guide and checks that the skill loaded."

```bash
git add -A
git commit -m "docs: align the MCP guide and the pipeline-status example"
```
