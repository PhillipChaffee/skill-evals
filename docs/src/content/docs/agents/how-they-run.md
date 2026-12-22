---
title: How each harness is started
description: How each harness loads a plugin, takes the prompt, and what it reports.
---

[Harnesses](harnesses.md) lists the harnesses in the order `run` and `score` prefer them. Pi leads because it has the smallest measured install (Pi 204 MB, OpenCode 412 MB, Codex 424 MB), starts in about a second, and reports tokens and cost.

| Harness       | Executable | How a plugin is loaded                                                        | How the prompt is passed | Reports                                                      |
| ------------- | ---------- | ----------------------------------------------------------------------------- | ------------------------ | ------------------------------------------------------------ |
| `pi`          | `pi`       | `-e <dir>` with discovery switched off (`-ne -ns -np`)                        | on standard input        | tokens, cost                                                 |
| `claude-code` | `claude`   | `--plugin-dir <dir>`                                                          | after `--`               | tokens, cost, loaded plugins, skills, agents and MCP servers |
| `cursor`      | `node`     | Not supported. Skills subjects go in the temporary home's `.cursor/skills`.   | JSON on standard input   | tokens when supplied by the SDK; no cost or loading report   |
| `opencode`    | `opencode` | a `plugin` entry in the new home's `opencode.json`                            | after `--`               | tokens, cost                                                 |
| `codex`       | `codex`    | `codex plugin marketplace add <dir>` and `codex plugin add` into the new home | after `--`               | tokens                                                       |

To use a different executable, set `SKILL_EVALS_BIN_<ID>` (for example `SKILL_EVALS_BIN_CLAUDE_CODE=/opt/bin/claude`). Use it when a version-manager shim needs your real home directory to find the binary.

## Cursor

The `cursor` harness uses the local SDK. Install `@cursor/sdk@1.6.0` alongside `skill-evals` in the same npm project and run `skill-evals` with Node 22.13 or later. Set `CURSOR_API_KEY` and name a model with `--model` or the case's `model`. A case's model takes precedence. The Cursor CLI and its login files are not used.

The worker runs with the same Node executable as `skill-evals` by default. `SKILL_EVALS_BIN_CURSOR` overrides only that worker's Node launcher. The override must also support Node 22.13 or later and does not replace the SDK or let `skill-evals` run on an older Node.

Cursor supports `none` and skills subjects. It does not support plugin subjects, `--isolated`, or `--max-cost`. Under `--sandbox`, the project and cases directories are hidden, so install `skill-evals` and `@cursor/sdk@1.6.0` outside those directories (or expose a non-input installation directory via `sandboxExpose`). If `--sandbox` hides the worker or SDK, the run fails without trying again outside the sandbox. Earlier Cursor CLI runs and their cached judge answers are not reused for SDK runs.

The SDK adapter recognizes reads of staged skill files, not a startup inventory. An observed `SKILL.md` read can count as a load, but `subjectLoaded` stays null. `maxTurns` limits main SDK steps. For mock MCP, the runner requires server discovery even when the prompt needs no tool calls, and compares calls and replies with the mock journal.

The adapter passes `loadParentRules: false` to the SDK. It enables project settings for actor prompts only when it installs workspace rules or an instruction file. That does not prove which rules the model saw. [What was verified](verified.md#cursor-sdk-160-with-a-real-model) records the live tests and their limits.

## Check a harness on your machine

`skill-evals check` runs one small prompt in each installed harness. It reports whether the harness ran, whether it reported the subject as loaded, which skills the agent loaded, and which record fields the adapter filled. A harness that fails, for example because it has no login, gets its own error message in its row, and the next harness still runs.
