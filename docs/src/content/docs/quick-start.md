---
title: Quick start
description: Install skill-evals, write one case, and get a first score.
---

Read [Safety](safety.md) first: every run is unattended and has full permissions in its harness.

## Install

You need Node 22 or later, on macOS or Linux, and at least one of the five supported harnesses: Pi, Claude Code, Cursor, OpenCode or Codex.

```sh
npm install --save-dev skill-evals
```

Check which harnesses work on this machine:

```sh
npx skill-evals check
```

## Run a first case

A case is a folder with a prompt and the checks to score it with. Run this in the folder that holds your skills, and replace `greet` with the name of one of your skills:

```sh
mkdir -p evals/cases/greeting
echo 'Give me a greeting to start my day.' > evals/cases/greeting/prompt.md
echo '{ "checks": [{ "type": "skill_loaded", "skill": "greet" }] }' > evals/cases/greeting/case.json
```

The prompt doesn't name the skill, so the case asks whether the agent picks the skill up on its own. Run it without your skills (A) and with them (B):

```sh
npx skill-evals run --a none --model <model-id>
```

The report shows how often the skill loaded on each side. [`examples/cases/`](https://github.com/PhillipChaffee/skill-evals/tree/main/examples/cases) in the repository has a case for every check type that you can copy.

Each run starts in a new, empty home directory, so your own settings and default model are not there. Pass `--model`, or set `model` in the [config file](reference/config.md). Without it each harness uses its built-in default, which may be a provider you have no key for.

From here:

- [Write a case](guides/write-a-case.md) says how to pick the question a case asks, and why one case should not ask both.
- `--a` and `--b` each take a directory, a git ref of the project, or `none`. The defaults compare `main` (A) with the project folder and its uncommitted changes (B). See [Subjects](concepts/subjects.md).
- `skill-evals score` scores one set of skills with no comparison.
- [Organise a suite](guides/organise-a-suite.md) shows how to nest cases, tag them, and select some with `--case` and `--tag`.
- `--min-score 0.8` makes the command exit 1 when the suite score is under 0.8, so it can gate a pull request. See [Scores](guides/pass-bars.md).
