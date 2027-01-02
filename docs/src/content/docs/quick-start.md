---
title: Quick start
description: Test whether a greeting skill gives the exact answer you expect.
---

Your `greet` skill must reply with one sentence. Ask Claude Code for a greeting and check the exact words.

You need Node.js 22 or later on macOS or Linux. Sign in to Claude Code with access to `sonnet`.

On macOS, Claude Code keeps its sign-in in the Keychain, which a run cannot use. Run `claude setup-token` and export the token it prints as `CLAUDE_CODE_OAUTH_TOKEN`, or export an `ANTHROPIC_API_KEY`. [How a run signs in](agents/how-they-run.md#how-a-run-signs-in) says what each one bills.

<span id="install"></span>

<details>
<summary>Install skill-evals 0.1.0 from GitHub</summary>

Start in an empty folder with Git installed.

```sh
git clone --depth 1 --branch main \
  https://github.com/PhillipChaffee/skill-evals.git
mkdir greeting-demo
npm ci --prefix ./skill-evals
npm pack ./skill-evals --pack-destination ./greeting-demo --silent
cd greeting-demo
npm init -y
npm install --save-dev ./skill-evals-*.tgz
```

</details>

## Use Cursor instead

Install the optional SDK in the same npm project as `skill-evals`. Cursor needs Node 22.13 or later, `CURSOR_API_KEY`, and a model ID your key can use. It does not use the Cursor CLI or its login.

```sh
npm install --save-dev @cursor/sdk@1.6.0
```

In the score command below, use `--harness cursor --model <model-id>` in place of `--harness claude-code --model sonnet`. The output path starts with `results/cursor/`. The [Cursor verification notes](agents/verified.md#cursor-sdk-160-with-a-real-model) describe the live tests and their limits.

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

The CLI finds the case automatically. The skill's folder name and the path under `evals/` give it the ID `greet/morning`. `--case greet/morning` selects that ID. To choose another skill's `evals/` folder, pass it with `--cases`; the ID keeps its prefix.

Read the prompt and case before you run them. The agent can run commands and write files without asking. [Safety](safety.md)

```sh
npx skill-evals score --case greet/morning \
  --harness claude-code --model sonnet --reps 1 --out results
```

This answer scores `1.00`. Extra words or a missing period score `0.00`.

```text
Good morning, and welcome to the day.
```

Read the answer and inspect the check’s score.

```sh
cat results/claude-code/greet/morning/subject1.final.md
npx skill-evals show results greet/morning
```

Next, [add a name to the greeting](guides/write-a-case.md) and make sure that the original greeting still works.
