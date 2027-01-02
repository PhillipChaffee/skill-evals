---
title: Overview
description: Test what your skill does and catch regressions when you change it.
---

A skill is a folder with a `SKILL.md`: instructions that a coding agent loads when a task fits them. skill-evals runs your skills in a real coding agent, checks what the agent did, and tells you whether an edit helped or hurt.

You write cases. A case is a prompt and one or more checks: of the agent's answer, the files it changed, or the commands it ran. Put them in an `evals/` folder beside each `SKILL.md`, in `skills/`, `.claude/skills/`, `.cursor/skills/` or any other folder named `skills`. The CLI finds them there.

[Test your first skill](quick-start.md) with Claude Code. [Results](results.md) shows two real comparisons, and [What was verified](agents/verified.md) says how far each of the five agents was tested. Claude Code and Cursor ran with real models. Codex, OpenCode and Pi ran a few cases with a free model.

> [!WARNING]
> Each run is unattended and has full permissions in its harness. The agent can run commands and write files without asking, so only run prompts you wrote or read. On Linux, `--sandbox` confines each agent with bubblewrap. On macOS it only blocks writes, and nobody has run it there yet. [Safety](safety.md)

## Next

- [Write a case](guides/write-a-case.md) for a new feature. Run it alongside your existing cases.
- [Compare two runs](guides/read-the-report.md#compare-two-saved-runs) to see which checks started or stopped passing.
- [Catch regressions in CI](guides/ci.md) when a single case gets worse.
