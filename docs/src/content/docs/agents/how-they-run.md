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

## How a run signs in

Each run has a new home directory, so the login has to be brought into it. Before the first run, `run` and `score` ask Claude Code whether a login reaches such a home. They stop with exit code 2 when none does, before anything is paid for. `check` reports the same in the harness's row.

| Claude Code login         | What to do                                                                                                                                                               |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/login` on Linux         | Nothing. The login in `~/.claude/.credentials.json` is copied.                                                                                                           |
| `/login` on macOS         | The login is in the Keychain, which skill-evals does not read. Use one of the next two rows.                                                                             |
| `CLAUDE_CODE_OAUTH_TOKEN` | Run [`claude setup-token`](https://code.claude.com/docs/en/authentication#generate-a-long-lived-token) and export the token it prints. It uses your Claude subscription. |
| `ANTHROPIC_API_KEY`       | Export a key from the Claude Console. Each run is billed to your Console account, by token.                                                                              |
| Vertex AI                 | `CLAUDE_CODE_USE_VERTEX`, `CLOUD_ML_REGION`, `ANTHROPIC_VERTEX_PROJECT_ID` and `GOOGLE_APPLICATION_CREDENTIALS` reach the run. A `gcloud` login in your home does not.   |
| Amazon Bedrock            | `CLAUDE_CODE_USE_BEDROCK`, `AWS_REGION`, `AWS_BEARER_TOKEN_BEDROCK` and the `AWS_*` key variables reach the run. Profiles in `~/.aws` do not.                            |

When `CLAUDE_CONFIG_DIR` or `CODEX_HOME` is set, the login comes from that directory, and never from the default one.

A refresh token works once: a run that spent yours would sign you out of your own agent. So the copy for Claude Code and Codex leaves it out. When your login has less than five minutes left, skill-evals runs `claude auth status` or `codex mcp list` once in your own home. Neither asks a model, and each makes the CLI renew its login and save it where your own agent finds it. Each run copies the login as it is when that run starts. A login that ends in the middle of a run fails that run; a token from `claude setup-token` lasts a year.

Claude Code does not start as root with the permissions a run needs. Run skill-evals as another user. In a container made for it, export `IS_SANDBOX=1` and list the name under `env` in the [config file](../reference/config.md).
