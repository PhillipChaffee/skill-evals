---
title: Quick start
description: Test whether a greeting skill gives the exact answer you expect.
---

A skill is a folder with a `SKILL.md`: instructions that a coding agent loads when a task fits them. In this page you write a small one, ask Claude Code to use it, and check its exact answer.

You need Node.js 22 or later on macOS or Linux, and Claude Code, signed in. To use another agent, read [Use Cursor instead](#use-cursor-instead) or [Supported harnesses](agents/harnesses.md).

On macOS, Claude Code keeps its sign-in in the Keychain, which a run cannot use. Run `claude setup-token` and export the token it prints as `CLAUDE_CODE_OAUTH_TOKEN`, or export an `ANTHROPIC_API_KEY`. [How a run signs in](agents/how-they-run.md#how-a-run-signs-in) says what each one bills.

<span id="install"></span>

## Install

`npx skill-evals` needs no install. To pin a version for a project, add it to that project instead. The commands below work either way.

```sh
npm install --save-dev skill-evals
```

## Create the skill and the case

Create an `evals/` folder beside `SKILL.md`. Each case gets its own folder.

```sh
mkdir -p skills/greet/evals/morning
```

Save this skill in `skills/greet/SKILL.md`.

```markdown
---
name: greet
description: Use when someone asks for a greeting to start their day.
---

Reply with exactly this sentence.

Good morning, and welcome to the day.
```

A case pairs a prompt with one or more checks. Save this prompt in `skills/greet/evals/morning/prompt.md`.

```text
Use the greet skill to give me a greeting to start my day.
```

Save this check in `skills/greet/evals/morning/case.json`. The `^` and `$` mark the start and end of the answer. `[.]` matches a period.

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

## Run a first case

The CLI finds the case automatically. The skill's folder name and the path under `evals/` give it the ID `greet/morning`, and `--case greet/morning` selects that ID. To choose another skill's `evals/` folder, pass it with `--cases`; the ID keeps its prefix.

Read the prompt and the case before you run them. The agent can run commands and write files without asking. [Safety](safety.md)

```sh
npx skill-evals score --case greet/morning \
  --harness claude-code --model haiku --reps 1 --out results
```

The command says how many agent runs it will start, and asks once whether it may run these cases. Answer `y`. It starts one run.

This answer scores `1.00`. Extra words or a missing period score `0.00`.

```text
Good morning, and welcome to the day.
```

Read the answer and the score of each check.

```sh
cat results/claude-code/greet/morning/subject1.final.md
npx skill-evals show results greet/morning
```

## Find out what the skill adds

An agent may give a good answer without your skill. Run the case with no skill and with yours.

```sh
npx skill-evals run --a none --case greet/morning \
  --harness claude-code --model haiku
```

`run` makes five runs of each side, so this is 10 agent runs. Before they start, it prints that number, and an estimate once it has earlier runs of the same case and model in its own results folder. A first run with `--out` does not count for that. On 2027-01-02, four runs of this case on `haiku` cost $0.0070 in all, as Claude Code reported it, so ten cost about two cents. Your own cases cost what their tasks cost. `--max-cost 1` starts no more runs once a dollar is spent.

[Read the report](guides/read-the-report.md) explains the verdict.

## Compare an edit

Commit the skill, edit `SKILL.md`, and run the command again without `--a none`. A is now the version on your default branch, and B is your working tree.

```sh
npx skill-evals run --case greet/morning \
  --harness claude-code --model haiku
```

Next, [add a name to the greeting](guides/write-a-case.md) and make sure that the original greeting still works.

## Use Cursor instead

Install the optional SDK in the same npm project as `skill-evals`. Cursor needs Node 22.13 or later, `CURSOR_API_KEY`, and a model ID your key can use. It does not use the Cursor CLI or its login.

```sh
npm install --save-dev skill-evals @cursor/sdk@1.6.0
```

In the commands above, use `--harness cursor --model <model-id>` in place of `--harness claude-code --model haiku`. The output path starts with `results/cursor/`. Cursor reports no cost, so it refuses `--max-cost`. The [Cursor verification notes](agents/verified.md#cursor-sdk-160-with-a-real-model) describe the live tests and their limits.
