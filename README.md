# skill-evals

Run your skills in a real coding agent, many times, and score what the agent did. Compare two versions of a skill before you merge the change.

> [!WARNING]
> Each run is unattended and has full permissions in its harness. The agent can run commands and write files without asking, so only run prompts you wrote or read. Add `--sandbox` to run each agent in an OS sandbox.

## Install

Node 22 or later, on macOS or Linux, and at least one of the five supported harnesses: Pi, Claude Code, Cursor, OpenCode or Codex.

```sh
npm install --save-dev skill-evals
```

Or run it without installing it:

```sh
npx skill-evals check
```

`check` runs one small prompt in each harness it finds and says what worked.

## Quick start

A case is a folder with a prompt and the checks to score it with:

```text
evals/cases/
  greeting/
    prompt.md     what the user types
    case.json     how to score the run
```

```sh
mkdir -p evals/cases/greeting
echo 'Give me a greeting to start my day.' > evals/cases/greeting/prompt.md
echo '{ "checks": [{ "type": "skill_loaded", "skill": "greet" }] }' > evals/cases/greeting/case.json
```

Run it without your skills (A) and with them (B):

```sh
npx skill-evals run --a none --model <model-id>
```

The report looks like this. The numbers are for illustration:

```text
| Case       | Score, A / B (B - A) | What moved                                            |
| ---------- | -------------------- | ----------------------------------------------------- |
| `greeting` | 0.00 / 0.80 (+0.80)  | The skill loaded in 0 of 5 runs on A and 4 of 5 on B. |

Suite score: 0.00 / 0.80 (+0.80)
```

Each run starts in a new, empty home directory, so your own default model is not there. Pass `--model`, or set `model` in the config file.

## Write cases

Each example is a `case.json`. Every check scores a run from 0 to 1. [`examples/cases/`](examples/cases) has a working case for every check type.

### Does the skill load when it should?

The prompt does not name the skill. One case checks that the agent picks the skill up, and another checks that it stays out.

```json
{ "checks": [{ "type": "skill_loaded", "skill": "commit-message" }] }
```

```json
{ "checks": [{ "type": "skill_not_loaded", "skill": "commit-message" }] }
```

### What does the answer say?

```json
{
  "checks": [
    { "type": "output_contains", "text": "Good morning" },
    { "type": "output_lacks", "pattern": "as an AI", "flags": "i" }
  ]
}
```

### What files did the agent leave?

Files in the case's `workspace/` folder are what the agent finds in its working directory.

```json
{
  "checks": [
    { "type": "file_exists", "path": "haiku.txt" },
    {
      "type": "file_matches",
      "path": "src/**/*.ts",
      "pattern": "export function parse"
    },
    { "type": "file_unchanged", "path": "test" },
    { "type": "files_changed_only", "allow": ["src/**"] }
  ]
}
```

### Does the result pass a command?

The command runs in the workspace after the agent exits. Put scripts the agent must not see under the case's `grader/` folder.

```json
{
  "checks": [
    { "type": "command", "run": "npm test" },
    {
      "type": "command",
      "run": "node \"$SKILL_EVALS_GRADER_DIR/held-out.mjs\"",
      "stdoutMatches": "^ok "
    }
  ]
}
```

### How did the agent work?

Check the tools it called, how often it called them, and in what order.

```json
{
  "checks": [
    {
      "type": "tool_called",
      "kind": "shell",
      "inputMatches": "npm test",
      "min": 1
    },
    { "type": "tool_not_called", "kind": "shell", "inputMatches": "git push" },
    {
      "type": "tool_order",
      "before": { "kind": "edit", "inputMatches": "src/" },
      "after": { "kind": "shell", "inputMatches": "npm test" }
    },
    { "type": "agent_dispatched", "agent": "researcher", "min": 2 }
  ]
}
```

A tool `kind` is one of `shell`, `read`, `write`, `edit`, `search`, `web`, `skill`, `subagent`, `question`, `mcp` or `other`.

For Claude Code cases, [define a mock MCP tool once](docs/src/content/docs/guides/write-a-case.md#mock-mcp-servers). Each case selects the server directory in `mcp` and lists its own replies in `mcpResponses`. The [polling case](examples/cases/pipeline-status/poll/case.json) gets `running` then `success`; the [failure case](examples/cases/pipeline-status/failed/case.json) uses the same tool and gets `failed`.

### Is the answer good?

A model scores the answer against a rubric that you write. A judge's score moves between runs, so keep the default of five reps or use more.

```json
{
  "checks": [
    {
      "type": "judge",
      "rubric": "The message has a subject line of at most 50 characters and explains why the change was made."
    }
  ]
}
```

The judge reads text the agent wrote. Claude Code starts its judge with no tools. A judge in any other harness keeps its tools, so the run needs `--sandbox`, or `--judge-api anthropic` to ask the model over the API.

### Several turns

Use `turns` in place of `prompt.md`. Each `prompt` is a file in the case folder. A turn's own checks look at that turn only.

```json
{
  "turns": [
    { "prompt": "fix.md" },
    {
      "prompt": "push.md",
      "checks": [
        { "type": "tool_called", "kind": "shell", "inputMatches": "npm test" }
      ]
    }
  ],
  "checks": [{ "type": "file_unchanged", "path": "test" }]
}
```

A turn can also invoke a skill (`{ "invoke": { "skill": "review" } }`) or be a `compact`, `clear` or `resume` event.

### One case, put several ways

Each variant runs as its own case, `commit-help@paraphrase` and so on. A held-out variant runs only with `--heldout`, so that tuning a skill doesn't see it.

```json
{
  "checks": [{ "type": "skill_loaded", "skill": "commit-message" }],
  "variants": [
    {
      "id": "paraphrase",
      "prompt": "Could you draft a message for my staged changes?"
    },
    { "id": "hurry", "promptAppend": "I'm in a hurry. Don't ask me anything." },
    {
      "id": "plain-words",
      "prompt": "what do I put in the commit",
      "heldout": true
    }
  ]
}
```

### Set up the workspace

Steps run in the workspace before the agent starts.

```json
{
  "setup": [
    {
      "git": { "init": true, "branch": "main", "commitAll": "initial import" }
    },
    {
      "run": "git checkout -q -b feature && echo x > app.txt && git add -A && git commit -qm wip"
    }
  ],
  "checks": [
    {
      "type": "command",
      "run": "git rev-list --count main..HEAD",
      "stdoutMatches": "^1$"
    }
  ]
}
```

### The other case keys

```json
{
  "description": "What the case shows, in one sentence.",
  "tags": ["routing"],
  "targets": ["commit-message"],
  "weight": 1,
  "minScore": 0.8,
  "reps": 10,
  "model": "<model-id>",
  "timeoutSeconds": 600,
  "maxTurns": 20,
  "network": "open",
  "requires": ["mcp", "bin:git"],
  "env": { "CASE_REGION": "eu", "TZ": "UTC" },
  "setup": [{ "run": "npm ci" }],
  "checks": [{ "type": "skill_loaded", "skill": "commit-message", "weight": 2 }]
}
```

Only `checks` is required, plus a `prompt.md`, `turns` or `variants`. `fixtures` lists shared folders to copy into the workspace, and `home` names a folder to copy into the agent's home directory. [Checks](docs/src/content/docs/reference/checks.md) lists every key, every check type, and their fields. Run `npx skill-evals init <id> --kind trigger` to start a case from a template. The kinds are `trigger`, `negative`, `behaviour`, `outcome`, `pressure`, `prose`, `shell` and `agent`.

## Run

Compare `main` (A) with your working folder and its uncommitted changes (B). These are the defaults:

```sh
npx skill-evals run
```

Each side takes a folder, a git ref, or `none`:

```sh
npx skill-evals run --a v1.2.0 --b ./skills-next
```

Score one set of skills, with no comparison:

```sh
npx skill-evals score --subject ./skills
```

Fail the command when the score is too low or did not improve, to gate a pull request:

```sh
npx skill-evals run --min-score 0.8 --min-delta 0
```

Choose harnesses, cases and effort:

```sh
npx skill-evals run --harness claude-code,codex --tag routing --reps 10 --jobs 4 --max-cost 5
```

Check what a run would do and cost, without starting an agent:

```sh
npx skill-evals plan
```

Score the stored runs again after you change a check:

```sh
npx skill-evals rejudge <out-dir>
```

Read what one run did, event by event:

```sh
npx skill-evals show <out-dir> greeting
```

Other commands:

| Command        | What it does                                                                                                      |
| -------------- | ----------------------------------------------------------------------------------------------------------------- |
| `validate`     | Checks the suite without running it.                                                                              |
| `list`         | Lists the harnesses and the cases.                                                                                |
| `explain <id>` | Prints one case with every default written out.                                                                   |
| `diff <a> <b>` | Compares two sets of results.                                                                                     |
| `calibrate`    | Measures how much scores move when nothing changed. Pass the result to `run --noise`.                             |
| `prune`        | Deletes the output folders that commands made when `--out` wasn't given. `--older-than <days>` keeps recent ones. |

The exit code is 0 when everything passed, 1 for a score under the bar, 2 for a usage error, 3 for invalid runs, 4 when a budget stopped the command, and 5 for any other error. [Commands and flags](docs/src/content/docs/reference/commands.md) has every flag.

## Configure

An optional `skill-evals.config.json` in the project root sets defaults. A flag wins over the file.

```json
{
  "$schema": "./node_modules/skill-evals/schema/config.schema.json",
  "cases": "evals/cases",
  "harness": "claude-code",
  "model": "<model-id>",
  "reps": 5,
  "jobs": 4,
  "maxCost": 10,
  "minScore": 0.8,
  "judgeApi": "anthropic",
  "judgeModel": "<model-id>",
  "report": ["md", "html"]
}
```

Each key with a flag is that flag's default.

| Key                       | Flag                 | What it sets                                                                                   |
| ------------------------- | -------------------- | ---------------------------------------------------------------------------------------------- |
| **Cases**                 |                      |                                                                                                |
| `cases`                   | `--cases`            | The folders that hold the cases. Default: `evals/cases`.                                       |
| `heldoutCases`            | `--heldout-cases`    | Folders of cases that run only with `--heldout`.                                               |
| `lenient`                 | `--lenient`          | Warns about an unknown key in a case file instead of failing.                                  |
| `blindingWords`           |                      | Words that tell the agent it is being tested. `validate` looks for them.                       |
| `maxJudgedWeightShare`    |                      | How much of a case's weight judged checks may carry before `validate` warns. Default: 0.5.     |
| **The agent**             |                      |                                                                                                |
| `harness`                 | `--harness`          | Comma-separated harness ids, or `all`. Default: the first installed one.                       |
| `model`                   | `--model`            | The model, passed to the harness unchanged.                                                    |
| `env`                     |                      | Names of extra environment variables the harness gets.                                         |
| `historyMode`             | `--history-mode`     | How a case's `history.json` reaches the agent: `preamble` or `native`.                         |
| `rules`                   |                      | A folder of the subject whose files are its rules.                                             |
| `instructionFile`         |                      | A file of the subject that the harness reads as its instructions, such as `AGENTS.md`.         |
| `subjectExclude`          |                      | Globs of subject paths that a run never gets.                                                  |
| **Isolation**             |                      |                                                                                                |
| `isolated`                | `--isolated`         | Loads nothing but the subject. A run is invalid when the harness reports anything else loaded. |
| `sandbox`                 | `--sandbox`          | Runs each agent in an OS sandbox: bwrap on Linux, sandbox-exec on macOS.                       |
| `sandboxExpose`           |                      | Extra paths the sandbox binds back in, read-only.                                              |
| `keepWorkspaces`          | `--keep-workspaces`  | Archives each run's workspace and home in the output folder.                                   |
| **Effort and budget**     |                      |                                                                                                |
| `reps`                    | `--reps`             | Runs for each subject and case. Default: 5.                                                    |
| `jobs`                    | `--jobs`             | How many runs go at once.                                                                      |
| `retries`                 | `--retries`          | Retries for a run that failed for a reason that isn't the agent's, such as a rate limit.       |
| `maxCost`                 | `--max-cost`         | Stops starting runs after this many US dollars.                                                |
| `maxDuration`             | `--max-duration`     | Stops starting runs after this many minutes.                                                   |
| **Judged checks**         |                      |                                                                                                |
| `judgeHarness`            | `--judge-harness`    | The harness that scores `judge` checks.                                                        |
| `judgeModel`              | `--judge-model`      | The model that scores `judge` checks.                                                          |
| `judgeApi`                | `--judge-api`        | Asks the judge over an API instead of a harness. Only `anthropic`.                             |
| `judgeUrl`                | `--judge-url`        | The base URL of the judge API.                                                                 |
| `judgeKeyVar`             |                      | The variable that holds the judge API key. Default: `ANTHROPIC_API_KEY`.                       |
| `judgeTimeout`            |                      | Seconds one judge request may take. Default: 120.                                              |
| `judgeFallbacks`          |                      | Asks the judge API to fall back when the model refuses. Default: `true`.                       |
| `decisionModel`           | `--decision-model`   | The model that scores `decision` checks.                                                       |
| `decisionUrl`             | `--decision-url`     | The base URL of the decision model's API.                                                      |
| `decisionTimeout`         | `--decision-timeout` | Seconds one decision request may take.                                                         |
| **Pass bars and reports** |                      |                                                                                                |
| `minScore`                | `--min-score`        | The lowest suite score that passes.                                                            |
| `minDelta`                | `--min-delta`        | The least improvement, B minus A, that passes.                                                 |
| `noise`                   | `--noise`            | A `noise.json` from `calibrate`. A change inside the noise reads "within noise".               |
| `maxInvalid`              | `--max-invalid`      | The share of runs that may be invalid before the command exits 3.                              |
| `seed`                    | `--seed`             | The seed behind every confidence interval, so a report can be reproduced.                      |
| `report`                  | `--report`           | Report formats: `md`, `json`, `junit` or `html`.                                               |

[Config file](docs/src/content/docs/reference/config.md) has every key in full.

## Harnesses

| Harness     | Id            |
| ----------- | ------------- |
| Pi          | `pi`          |
| Claude Code | `claude-code` |
| Cursor      | `cursor`      |
| OpenCode    | `opencode`    |
| Codex       | `codex`       |

One case format works in all five. A check that a harness can't observe is reported as not applicable, never as a pass. Only Claude Code has been run against a real model so far. [What was verified](docs/src/content/docs/agents/verified.md) says what was confirmed for each harness.

## More

- [Documentation](docs/src/content/docs/index.md): guides, concepts and the full reference.
- [Migrate from 0.0.1](docs/src/content/docs/guides/migrate-from-0-0-1.md): some scores and exit codes changed.
- [Safety](docs/src/content/docs/safety.md): what a run may do on your machine.

## License

[MIT](LICENSE)
