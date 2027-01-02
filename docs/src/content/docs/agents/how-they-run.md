---
title: How each harness is started
description: How each harness loads a plugin, takes the prompt, and what it reports.
---

[Harnesses](harnesses.md) lists the harnesses in the order `run` and `score` prefer them. The order follows how much of each harness was [proven with a real model](verified.md), so Claude Code leads. The report names the harness that ran and why it was chosen.

| Harness       | Executable | How a plugin is loaded                                                        | How the prompt is passed | Reports                                                      |
| ------------- | ---------- | ----------------------------------------------------------------------------- | ------------------------ | ------------------------------------------------------------ |
| `claude-code` | `claude`   | `--plugin-dir <dir>`                                                          | after `--`               | tokens, cost, loaded plugins, skills, agents and MCP servers |
| `cursor`      | `node`     | Not supported. Skills subjects go in the temporary home's `.cursor/skills`.   | JSON on standard input   | tokens when supplied by the SDK; no cost or loading report   |
| `pi`          | `pi`       | `-e <dir>` with discovery switched off (`-ne -ns -np`)                        | on standard input        | tokens, cost                                                 |
| `opencode`    | `opencode` | a `plugin` entry in the new home's OpenCode configuration                     | after `--`               | tokens, cost                                                 |
| `codex`       | `codex`    | `codex plugin marketplace add <dir>` and `codex plugin add` into the new home | after `--`               | tokens                                                       |

To use a different executable, set `SKILL_EVALS_BIN_<ID>` (for example `SKILL_EVALS_BIN_CLAUDE_CODE=/opt/bin/claude`). Use it when a version-manager shim needs your real home directory to find the binary.

## Logins

Each harness gets the files and variables that hold its own login, and no other secret of your shell.

| Harness       | Files, copied from your home                   | Variables                                                                                                                                                                                                                                                                                                                                                                           |
| ------------- | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `claude-code` | `.claude/.credentials.json`                    | `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_BASE_URL`, `CLAUDE_CODE_OAUTH_TOKEN` (a subscription token from `claude setup-token`). With `CLAUDE_CODE_USE_BEDROCK=1` also `AWS_REGION`, `AWS_PROFILE`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` and `AWS_SESSION_TOKEN`. `CLAUDE_CODE_USE_VERTEX` is passed on alone, so name the other variables of Vertex in `env` |
| `cursor`      | none                                           | `CURSOR_API_KEY`, which a command that uses Cursor cannot start without                                                                                                                                                                                                                                                                                                             |
| `pi`          | `.pi/agent/auth.json`, `.pi/agent/models.json` | `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_BASE_URL`, `OPENAI_API_KEY`, `OPENAI_BASE_URL`                                                                                                                                                                                                                                                                              |
| `opencode`    | `.local/share/opencode/auth.json`              | the same as Pi                                                                                                                                                                                                                                                                                                                                                                      |
| `codex`       | `.codex/auth.json`                             | `CODEX_API_KEY`. Codex reads no login from `OPENAI_API_KEY`                                                                                                                                                                                                                                                                                                                         |

A key that is not in the table, such as `OPENROUTER_API_KEY`, must be named in the `env` key of `skill-evals.config.json`. A harness that fails without one is reported with the name of the variable. This is a whole configuration for Pi on OpenRouter:

```json
{
  "harness": "pi",
  "model": "openrouter/<model id>",
  "env": ["OPENROUTER_API_KEY"]
}
```

On Amazon Bedrock, Pi and OpenCode need the `AWS_*` variables in `env` too.

## Pi

The `pi` package is [`@earendil-works/pi-coding-agent`](https://www.npmjs.com/package/@earendil-works/pi-coding-agent). The older `@mariozechner/pi-coding-agent` is deprecated.

A run takes your default provider and model from `~/.pi/agent/settings.json`, and nothing else of that file. The run record names the model that answered. Pi's own retries are off, because a request that it repeats counts as a turn. Use `--retries` instead, which starts the run again after a rate limit. The run writes that file, so a case cannot bring its own in its `home` directory.

## Codex

Codex 0.180.0 leaves the skills' descriptions out of what the model sees by default. A run turns the descriptions back on (`features.omit_skill_descriptions=false`), since a skill's description is what makes an agent load it. So a skill may load in a run and not in your own Codex, unless you set the same feature there.

Your `~/.codex/config.toml` is not used, so a run does not see a model provider that you configured in it. A case can bring its own in its `home` directory, as `.codex/config.toml`. Name the variable that the provider reads its key from in `env`.

Codex cannot start with no tools, so it can judge only under `--sandbox`.

## OpenCode

Your `~/.config/opencode/opencode.json` is not used, so a run does not see a provider that you configured in it. A case can bring its own in its `home` directory. Name the variable that holds your provider's key in `env`.

When a usage limit is reached, OpenCode waits and prints nothing. A run reads its log and ends at once with the limit as its error.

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
