---
title: Overview
description: Test what your skill does and catch regressions when you change it.
---

Test your skill on the tasks you wrote it for. Check the agent’s answer, the files it changes, or the commands it runs. When you edit the skill, run the same cases again to see what improved and what broke.

Put an `evals/` folder beside each `SKILL.md`, in `skills/`, `.claude/skills/`, `.cursor/skills/` or any other folder named `skills`. The CLI finds the cases automatically.

[Test your first skill](quick-start.md) with Claude Code or the local Cursor SDK. Cursor needs the optional `@cursor/sdk@1.6.0` peer. See [Supported harnesses](agents/harnesses.md) for all five adapters and [What was verified](agents/verified.md) for the limits of their evidence.

> [!WARNING]
> Each run is unattended and has full permissions in its harness. The agent can run commands and write files without asking, so only run prompts you wrote or read. Add `--sandbox` to run each agent in an OS sandbox. [Safety](safety.md)

## Next

- [Write a case](guides/write-a-case.md) for a new feature. Run it alongside your existing cases.
- [Compare two runs](guides/read-the-report.md#compare-two-saved-runs) to see which checks started or stopped passing.
- [Catch regressions in CI](guides/ci.md) when a single case gets worse.
