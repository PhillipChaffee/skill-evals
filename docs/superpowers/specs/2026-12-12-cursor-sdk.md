# Local Cursor SDK support for skill-evals

An author should be able to run an existing skill folder against `none`, with the same prompt, model and staged mock servers on both sides. The runner must distinguish a task the agent failed from a trial that could not observe the behavior being scored.

## Scope

Replace the unverified `cursor-agent` launch behind `--harness cursor` with the local TypeScript SDK. Keep the existing commands, harness order, case format, checks, comparison, validity rules and result files. This is one adapter, not a new evaluation framework.

The first release supports `none` and skills subjects, including existing revision and skill selection logic that resolves to those kinds. An exported plugin is not a skills folder. Reject it with a message to point at its skills directory. Do not drop plugin behavior silently.

This work does not automate the desktop app, run a cloud agent, retain a second CLI backend, add a gating language, change another repository's suite or relax `--isolated`. An existing suite that requires strict isolation remains blocked.

## Global constraints

- Keep the package's Node.js `>=22` floor and macOS/Linux support. Cursor requires Node.js `>=22.13` and the optional peer `@cursor/sdk` `1.6.0`.
- Resolve the SDK beside the installed runner, never from case files. No SDK download at run time, no required runtime dependency for other harnesses and no vendor code in the tarball.
- Use `CURSOR_API_KEY` and an explicit model ID. No automatic credential fallback, model substitution, model-list preflight or extra account permissions.
- Use the ordinary filesystem for skills. Each attempt has a fresh home, workspace, temporary directory and session store. Never put credentials or private reasoning in the event stream, fixtures or archives.
- Keep the current process boundary, OS sandbox, timeout, retry, approval, blinding and case applicability policies. Do not bypass them to make a probe pass.
- A missing observation is unknown, not an empty list, zero cost or evidence of absence. Only declare a capability after a fixture test proves it.
- No live inference in default tests or CI. Use a configured key only for the explicit release checks.

## Installation and invocation

Install `skill-evals` and `@cursor/sdk@1.6.0` together in the caller's project. Keep `cursor` third in the registry. Node on `PATH` or an installed `cursor-agent` alone must not make Cursor a candidate. `SKILL_EVALS_BIN_CURSOR` now selects a Node-compatible launcher for the packaged worker. It is not a backend selector.

The agent model is `case.model ?? options.model`. The judge model is `case.judgeModel ?? options.judgeModel ?? options.model` for a harness judge. A missing effective model needs a diagnostic naming the appropriate flag. Pass the ID unchanged. `gemini-4-neon` was the verified parent model, not a product default.

The SDK runs the agent loop locally and uses a hosted model. The live probes worked with a CLI/SDK key even though model discovery returned HTTP 403. Discovery is not a prerequisite for local execution.

## Evidence and decisions

The baseline is `81b44a1`. On December 12, 2026 PST, 33 local SDK prompt attempts and one explicit summary exercised the following behaviors. Temporary probes used the existing grading functions on normalized observations. These were not runs through the packaged adapter.

| Behavior                         | Observed                                                                                                        | Initial contract                                                                  |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Skill folders and load detection | The greeting scored 0/2 without the skill and 2/2 with it. A natural request also recovered a body-only marker. | Stage real copies in `~/.cursor/skills`. A failed read is not a load.             |
| Mock MCP servers                 | Real calls matched the journal. A broken unused server looked healthy.                                          | Declare `mcp` only with independent per-server discovery evidence.                |
| Calls, arguments and outputs     | Calls paired. A 45,010-byte mock reply appeared as `""` without a truncation flag.                              | Preserve available outputs and errors. Reject mismatches. Withhold `toolOutputs`. |
| Intermediate assistant text      | A visible checkpoint preceded later reads.                                                                      | Declare `assistantText`. Keep the final answer separate.                          |
| Multiple prompts                 | A follow-up recalled a label not in its prompt.                                                                 | Declare `multiTurn`.                                                              |
| Resume and clear                 | Another process resumed the same ID. A fresh ID had no prior turns.                                             | Declare `resume` and `clear`. Keep the workspace.                                 |
| Tool durations                   | Two Tasks reported duration. Reads, edits and MCP calls did not.                                                | Keep observed durations only. Withhold `toolDurations`.                           |
| Turn grouping                    | Three steps contained 2, 2 and 0 calls. A one-step cap stopped after the first read.                            | Declare `turnGrouping` with a streaming counter and native limit handling.        |
| Subagent dispatch                | Two foreground Tasks exposed child identities.                                                                  | Declare `subagents`. Distinguish requested settings from the served model.        |
| Child calls and text             | One Task returned a final line. Neither trial exposed the child's reads as separate events.                     | Withhold `childCalls` and `childText`. Never assign a child action to the parent. |
| Slash invocation                 | With read enabled the model read the skill. Three tool-free attempts failed, including a manual-only skill.     | Native expansion remains unconfirmed. Withhold `userInvoke`.                      |
| Compaction                       | `summarize()` reported completion and recall survived.                                                          | Declare `compact` only for a reported successful summary.                         |
| Rules installation               | Project `.mdc` and `AGENTS.md` markers appeared with project settings enabled.                                  | Declare `rules` after proving the runner's Markdown mapping.                      |
| Hook reporting                   | Two file hooks ran. Only independent records contained their exits and context.                                 | Withhold `hooks`.                                                                 |
| Native synthetic history         | Four appended events persisted but produced zero conversation turns.                                            | Keep `history` via the preamble. Withhold `historyNative` and `sessionStore`.     |
| Judge without tools              | `tools: []` produced a parseable binary verdict and no calls.                                                   | Set `noTools: true` only on the tested judge path.                                |
| Tokens                           | 29 sends reported usage. Three cached session prompts included cache reads in the input count.                  | Use reported input and output once. Missing usage stays null.                     |
| Dollar limits                    | `getUsage()` returned HTTP 403. Run limits have no USD field.                                                   | `reportsCost: false`, `costUsd: null`. Refuse `--max-cost`.                       |
| Startup inventory                | No authoritative list of skills or plugin paths appeared.                                                       | Withhold `skillListing` and `loadedReport`.                                       |
| Verified isolation               | Settings filtered the control markers but supplied no inventory.                                                | Withhold `isolated`. Refuse the flag for either role.                             |
| Rule injection reporting         | Observed effects did not include a report of loaded rule text.                                                  | Withhold `rulesReport`.                                                           |
| Interactive replies              | Neither mode delivered a question that a caller could answer.                                                   | Withhold `askUser`. Do not parse prose as a question.                             |

The target set is exactly `assistantText`, `clear`, `compact`, `history`, `mcp`, `multiTurn`, `resume`, `rules`, `subagents` and `turnGrouping`. The [capability definitions](../../../src/capabilities.ts) distinguish these flags from host sandbox support, judging and accounting. Unsupported checks follow the existing [applicability rules](../../design/capabilities-and-not-applicable.md).

## Process and evidence boundary

The [session runner](../../../src/session-attempt.ts) already starts a child per sent turn, supplies standard input, watches output and reaps descendants. A private compiled Node entry point accepts one JSON request on stdin. It emits one versioned JSON object per line. It does not start another evaluator.

The child reads only the configured key into memory, removes it from the environment before loading the SDK, passes it explicitly, and never copies login files. It uses the case's working directory, the throwaway home and an attempt-local store under `TMPDIR`. The worker closes its agent and flushes the store before exiting. The parent retains ownership of deadlines, retries and cleanup.

For ordinary skill comparisons both arms select `["user"]`. Only explicitly installed project rules add `"project"`. Do not enable team, plugin, managed or all sources. A judge uses `[]` for sources and tools, has a fresh session, receives no subject or servers and takes at most one model step. This is not a claim of verified isolation.

Use one event source for each fact. Step boundaries, visible text and committed calls come from `onDelta`. Pair by call ID, not arrival position. The terminal result supplies final text, status and usage. A summary needs its own completion event. Never retain private reasoning, raw errors, environment maps or opaque checkpoint contents.

The [transcript](../../design/transcript-model.md) remains the only source of call order. Nested read errors and MCP `isError` override successful outer wrappers. Step duration is not tool duration. A confirmed SDK step limit yields the runner's valid `maxTurns` stop, not a crash or a fabricated answer.

## What makes a mock trial valid

Use the existing [staging, ordered queues and journal](../../design/mcp-mocks.md). Give the SDK only the selected stdio definitions. No server may inherit the SDK key. An unexpected configured provider stops the trial.

Each selected server must answer `initialize` and `tools/list` on the actual SDK connection for every sent prompt, even when zero business calls are expected. Record that observation separately from business calls in the attempt's private journal. Repeated discovery is normal. A launch, a separate preflight, a previous turn or a configured name is not proof.

An absent handshake, changed seal, hidden call, missing result, contradictory input, reply or error bit makes the trial invalid. Preserve an explicit empty string so the journal can detect silent loss. Never insert an unobserved call or repair a reply from the expected answer. Discovery records do not consume a reply or enter the exported mock log.

## Release criteria

1. The packed runner works in a clean project without `cursor-agent`. Other harnesses install and run offline without the SDK.
2. The existing [greeting](../../../test/real/cases/trigger/case.json), [file](../../../test/real/cases/file-output/case.json) and [delegation](../../../test/real/cases/subagent/case.json) cases work through the actual runner. The greeting control proves the grader can distinguish the two arms.
3. Both arms of the [tracker case](../../../examples/cases/mcp-mocks/case.json) get the title, do not post a comment and pass all three original checks. Only the skill arm reads the skill first and emits its hidden marker. This proves activation, not an improvement in title lookup.
4. The release checks also cover a broken idle mock, a cross-process conversation, a bounded stop, a rules control and a tool-free judgment. Retain sanitized captures and verify them offline. No invalid or skipped comparison counts as success.
5. A suite that requires `--isolated` still refuses Cursor before inference. Enabling it later requires a trustworthy per-run inventory of both skills and plugin paths, plus a negative control that detects a foreign load. The [isolation contract](../../design/subject-isolation.md) does not change.

The [SDK reference](https://docs.grok.com/build/agents-window/sdk/typescript) describes the public API. For token accounting, the tested `1.6.0` runtime used `inputTokens + outputTokens`, including cached inputs. A send with 5,396 input, 109 output and 3,265 cache reads totaled 5,505, not 8,770.
