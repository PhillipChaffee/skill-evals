# skill-evals

Run your skills in a real coding agent and check what the agent does. When you edit a skill, run the same cases again to see what improved and what broke.

> [!WARNING]
> Each run is unattended and has full permissions in its harness. The agent can run commands and write files without asking, so only run prompts you wrote or read. Add `--sandbox` to run each agent in an OS sandbox.

[Install the CLI and test your first skill](docs/src/content/docs/quick-start.md) with Node.js 22 or later on macOS or Linux. These examples use skill-evals 0.1.0 and Claude Code.

## Quick start

Put each skill’s cases in `evals/` beside its `SKILL.md`, in `skills/`, `.claude/skills/`, `.cursor/skills/` or any other folder named `skills`.

```text
skills/
  greet/
    SKILL.md
    evals/
      morning/
        prompt.md
        case.json
```

The CLI finds the cases automatically. [Choose a model](#configure) and run one case. `--case` filters by ID. `--cases skills/greet/evals` selects that skill's folder instead of auto-discovery; the ID is still `greet/morning`.

An `evals/evals.json` from the [agentskills guide](https://agentskills.io/skill-creation/evaluating-skills) works [as it is](docs/src/content/docs/guides/evals-json.md).

```sh
npx skill-evals list
npx skill-evals score --case greet/morning
```

If your Git repository has the skill on `main`, compare that version with your working tree.

```sh
npx skill-evals run
```

For example, you teach a skill to check a running pipeline again. These two cases use [one mock MCP tool](docs/src/content/docs/guides/mock-an-mcp-tool.md).

| Case                     | `main` | Your edits | What the agent did after the edit          |
| ------------------------ | -----: | ---------: | ------------------------------------------ |
| `pipeline-status/poll`   |   0.00 |       1.00 | Checked again and reported `success`.      |
| `pipeline-status/failed` |   1.00 |       0.50 | Read `failed` but told the user `success`. |

The average rose from 0.50 to 0.75. To catch the regression, [set a minimum for the failure case](docs/src/content/docs/guides/ci.md#protect-one-case).

## Write cases

A case pairs a prompt with checks. Create the `morning` case for the [greet skill](examples/skills/greet).

```sh
npx skill-evals init greet/morning --kind outcome
```

Save the request in `skills/greet/evals/morning/prompt.md`.

```text
Use the greet skill to give me a greeting to start my day.
```

Save the check in `skills/greet/evals/morning/case.json`.

```json
{
  "checks": [
    {
      "type": "output_matches",
      "pattern": "^Good morning, and welcome to the day[.]$"
    }
  ]
}
```

`Good morning, and welcome to the day.` scores 1. Extra words or a missing period score 0.

| Task                            | Example                                                             |
| ------------------------------- | ------------------------------------------------------------------- |
| Write the right file            | [Check the contents](examples/skills/demo/evals/file_matches)       |
| Leave the tests alone           | [Check for edits](examples/skills/demo/evals/file_unchanged)        |
| Produce code that passes a test | [Run a command](examples/skills/demo/evals/command)                 |
| Call tools in order             | [Check the sequence](examples/skills/demo/evals/tool_order)         |
| Choose a skill from the prompt  | [Check which skill loaded](examples/skills/demo/evals/skill_loaded) |

[Browse example skills](examples/skills) · [Write a case](docs/src/content/docs/guides/write-a-case.md) · [Check types](docs/src/content/docs/reference/checks.md)

<a id="run"></a>

## Compare saved runs

Save a result before you change the skill.

```sh
npx skill-evals score --subject ./skills --out before
```

After the edit, use the same cases, model, and harness.

```sh
npx skill-evals score --subject ./skills --out after
npx skill-evals diff before after
npx skill-evals show after greet/morning
```

`diff` shows which scores changed. Expect a revision warning when you edit the skill. `show` explains one run. [Read the report](docs/src/content/docs/guides/read-the-report.md)

### What does the skill add?

Compare the same tasks with and without the skill.

```sh
npx skill-evals run --a none --b ./skills
```

## Configure

Set defaults in `skill-evals.config.json`. Each case runs five times per version in this example.

```json
{ "harness": "claude-code", "model": "sonnet", "reps": 5 }
```

[Configuration](docs/src/content/docs/reference/config.md) · [Commands and flags](docs/src/content/docs/reference/commands.md) · [Exit codes](docs/src/content/docs/reference/exit-codes.md)

## Harnesses

Use `--harness` to choose Pi (`pi`), Claude Code (`claude-code`), Cursor (`cursor`), OpenCode (`opencode`), or Codex (`codex`).

For Cursor, install `@cursor/sdk@1.6.0` alongside `skill-evals`. This optional peer needs Node 22.13 or later. Set `CURSOR_API_KEY` and pass `--harness cursor --model <model-id>`. Cursor uses the local SDK, not the Cursor CLI.

Cursor supports skill directories, `none`, local mock MCP, workspace rules, multi-turn cases, and tool-free judging. It has no startup load report or cost, so it refuses `--isolated` and `--max-cost`. Its tracker example checks a lookup, not skill activation. Both pipeline-status cases need full tool outputs and do not apply on Cursor.

The installed Cursor SDK adapter ran `gemini-4-neon` for one repetition per case and arm. See the [live verification results](docs/src/content/docs/agents/verified.md#cursor-sdk-160-with-a-real-model) or [repeat the installed SDK checks](docs/src/content/docs/agents/verify-on-your-machine.md#verify-the-installed-cursor-sdk).

If a harness cannot observe a check, the report marks it as `not applicable`. [See what we tested with a real model](docs/src/content/docs/agents/verified.md).

## More

[Documentation](docs/src/content/docs/index.md) · [Migrate from 0.0.1](docs/src/content/docs/guides/migrate-from-0-0-1.md) · [Safety](docs/src/content/docs/safety.md)

## License

[MIT](LICENSE)
