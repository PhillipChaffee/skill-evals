# skill-evals

A skill is a folder with a `SKILL.md`: instructions that a coding agent loads when a task fits them. skill-evals runs your skills in a real coding agent, checks what the agent did, and tells you whether an edit helped or hurt.

[Documentation](https://phillipchaffee.github.io/skill-evals/docs/) · [Results](https://phillipchaffee.github.io/skill-evals/docs/results/) · [Safety](https://phillipchaffee.github.io/skill-evals/docs/safety/) · [Changelog](CHANGELOG.md)

> [!WARNING]
> The agent runs unattended, as you, with full permissions. It can run commands and change files without asking. Only run skills and cases that you wrote or read. See [Safety](#safety).

## Quick start

You need Node.js 22 or later on macOS or Linux, and [Claude Code](https://code.claude.com/docs/en/setup), signed in. On macOS, first run `claude setup-token` and export the token as `CLAUDE_CODE_OAUTH_TOKEN`, or export an `ANTHROPIC_API_KEY`. The login in the macOS Keychain does not reach a run. We have run real agents on Linux only, so [tell us](CONTRIBUTING.md) how it goes on a Mac.

In an empty Git repository, make a skill and one case. A case is a prompt and the checks that its answer must pass.

```sh
mkdir -p skills/greet/evals/morning

cat > skills/greet/SKILL.md <<'EOF'
---
name: greet
description: Use when someone asks for a greeting to start their day.
---

Reply with exactly this sentence.

Good morning, and welcome to the day.
EOF

cat > skills/greet/evals/morning/prompt.md <<'EOF'
Use the greet skill to give me a greeting to start my day.
EOF

cat > skills/greet/evals/morning/case.json <<'EOF'
{
  "checks": [
    {
      "type": "output_matches",
      "pattern": "^Good morning, and welcome to the day[.]$"
    }
  ]
}
EOF
```

Run the case once. The command shows what it will run and asks first. Answer `y`.

```sh
npx skill-evals score --model haiku --reps 1
```

Now find out what the skill adds. This runs the case five times without the skill and five times with it.

```sh
npx skill-evals run --a none --model haiku
```

On Linux, add `--sandbox` when you test your own skill this way. Without it, an agent that searches the disk can find the skill in your project.

Then commit the skill, change it, and compare. Without `--a`, `run` compares your default branch with the files on disk.

```sh
git add skills && git commit -m "Add the greet skill"
echo "Then add a second sentence with a tip for the day." >> skills/greet/SKILL.md
npx skill-evals run --model haiku
```

The edit breaks the exact answer that the case asks for, so expect the verdict `hurt`.

To test your own skill, run `npx skill-evals init <skill>/<case> --kind answer` in its project and edit the two files it writes. The CLI finds cases in `evals/` beside each `SKILL.md`, in any folder named `skills`, such as `.claude/skills/`.

## What you get

This is from a real comparison on `claude-haiku-5-5`. The first draft of [`pipeline-status`](examples/skills/pipeline-status) looked up a pipeline once. The edit tells it to look again when the pipeline is still running. A is the draft, B is the edit, and some columns are left out.

| Case                   | Score, A / B (B - A) | Verdict                                |
| ---------------------- | -------------------- | -------------------------------------- |
| pipeline-status/poll   | 0.25 / 1.00 (+0.75)  | helped (+0.75, 95% +0.29..+0.75)       |
| pipeline-status/failed | 1.00 / 1.00 (+0.00)  | within noise (+0.00, 95% −0.43..+0.43) |

`Suite delta: helped (+0.38, 95% +0.06..+0.59) over 2 cases`

The draft answered `running` in all five runs of `poll`, and the edit answered `success` in all five. A score is the share of checks that passed, from 0 to 1. `within noise` means that the runs could not tell the two apart. On a terminal you get a short report. The full one, `report.md` in the results folder, also shows each check, the time, the tokens and the cost. [Results](https://phillipchaffee.github.io/skill-evals/docs/results/) has this run and a second one, of the AI SDK's public skill, where five runs could not tell.

## What it costs

`run` makes five runs of each version of each case, so one case is 10 agent runs, and ten cases are 100. Each is a real session, billed to your login or API key. On `claude-haiku-5-5`, the comparison above was 20 runs and cost $0.048, and 30 runs on small coding tasks cost $0.47. Larger tasks and models cost more.

Before it starts, `run` prints the number of runs, and a cost estimate when it has earlier results for the same cases and model. `--dry-run` prints the plan and starts nothing. `--max-cost 2` starts no new run after two dollars. `--reps` sets the number of runs of each version.

Five runs show a large change, such as a skill that the agent never loads. They often miss a smaller one: a case that drops from passing always to passing 60% of the time reads `hurt` in 32% of comparisons, and in 87% with `--reps 20`. [What `within noise` means](https://phillipchaffee.github.io/skill-evals/docs/guides/read-the-report/#what-within-noise-means)

## Safety

Each run gets a fresh workspace and a fresh home, with a copy of your agent's login. That keeps runs apart. It does not hold the agent in: without a sandbox it can reach everything you can.

- **Linux.** `--sandbox` runs the agent in [bubblewrap](https://github.com/containers/bubblewrap). The agent cannot see your project, the cases or your home, apart from the programs on your `PATH`, and it can write only to its own folders. It keeps its login and the network. A scripted stand-in for an agent tried to read `~/.ssh` and to undo the sandbox on one Linux machine. Every attempt failed. Ubuntu 24.04 needs [one more step](https://phillipchaffee.github.io/skill-evals/docs/safety/#when-bwrap-cannot-start).
- **macOS.** `--sandbox` only blocks writes, and nobody has tested it on a Mac yet. Use a container or a virtual machine for anything you do not trust.
- **Scripts in a case** always run as you, outside the sandbox. The command shows them and asks before the first run.

[Safety](https://phillipchaffee.github.io/skill-evals/docs/safety/) has the details. [Report a vulnerability](SECURITY.md) in private.

## Which agents it runs

| Agent       | Tested with                                                                   |
| ----------- | ----------------------------------------------------------------------------- |
| Claude Code | Real models. It is the default, and it was tested most.                       |
| Cursor      | A real model, one run of each case, through the optional `@cursor/sdk@1.6.0`. |
| Codex       | A few cases with a free model.                                                |
| OpenCode    | A few cases with a free model.                                                |
| Pi          | A few cases with a free model.                                                |

Choose one with `--harness`. Not every agent reports everything, and a check that an agent cannot answer is marked `not applicable`, never passed. [What was verified](https://phillipchaffee.github.io/skill-evals/docs/agents/verified/) has every run behind this table, and [Supported agents](https://phillipchaffee.github.io/skill-evals/docs/agents/how-they-run/) has the setup of each.

## When to use something else

Other tools test skills too. This is what their own documentation said on 2027-01-02.

| Use                                                                                                 | When                                                                                                                                                                                                                                                                                                                                                                                        |
| --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`claude plugin eval`](https://code.claude.com/docs/en/plugin-evals)                                | You ship a Claude Code plugin and only need Claude Code. It is built in, compares runs with and without the plugin, can mock MCP servers and sandboxes shell commands. It has no graders that run your own code.                                                                                                                                                                            |
| [skill-creator](https://github.com/anthropics/skills/blob/main/skills/skill-creator/SKILL.md)       | You are writing a skill and want Claude to draft it, try it and improve it with you in one conversation. It compares with no skill or the old version, and can tune the description.                                                                                                                                                                                                        |
| [promptfoo](https://github.com/promptfoo/promptfoo/blob/main/site/docs/guides/test-agent-skills.md) | You already test prompts or models with it, or need red teaming. It can compare copies of a skill through the SDKs of Claude, Codex and OpenCode.                                                                                                                                                                                                                                           |
| skill-evals                                                                                         | You keep skills in Git and want every edit compared with the default branch, on your machine or [in CI](https://phillipchaffee.github.io/skill-evals/docs/guides/ci/). Checks can look at files, commands, tool calls and [your own test scripts](https://phillipchaffee.github.io/skill-evals/docs/reference/case-files/#commands-after-the-run), and each verdict comes with an interval. |

The [`skill-evals` package on PyPI](https://pypi.org/project/skill-evals/) is a different tool by another author. This one is on npm.

## More

- [Write a case](https://phillipchaffee.github.io/skill-evals/docs/guides/write-a-case/) and [every check type](https://phillipchaffee.github.io/skill-evals/docs/reference/checks/)
- [Read the report](https://phillipchaffee.github.io/skill-evals/docs/guides/read-the-report/) and [compare saved runs](https://phillipchaffee.github.io/skill-evals/docs/guides/rejudge-and-diff/)
- [Mock an MCP tool](https://phillipchaffee.github.io/skill-evals/docs/guides/mock-an-mcp-tool/)
- [Commands and flags](https://phillipchaffee.github.io/skill-evals/docs/reference/commands/) and the [config file](https://phillipchaffee.github.io/skill-evals/docs/reference/config/)
- [Example skills](examples/skills)
- [Contributing](CONTRIBUTING.md)

## License

[MIT](LICENSE)
