---
title: Results
description: Real comparisons with their numbers, what they cost, and what they do not show.
---

These are whole runs, not chosen ones from a larger set. Each was made on 2027-01-02 on Linux, with Claude Code 2.1.358 and the model that it calls `haiku`, `claude-haiku-5-5`. The cost is what Claude Code reported.

## An edit that helps: pipeline-status

[`pipeline-status`](https://github.com/PhillipChaffee/skill-evals/tree/main/examples/skills/pipeline-status) is a small example skill. It looks up a GitLab pipeline through a [mock MCP tool](guides/mock-an-mcp-tool.md). In the `poll` case the tool answers `running` and then `success`. In the `failed` case it answers `failed`.

The first draft, on `main`, said this:

```text
Call get_pipeline with the project ID and pipeline ID.
Reply with only the status.
```

The edit adds one line: `If the status is running, call get_pipeline once more.`

```sh
npx skill-evals run --model haiku --jobs 4 --max-cost 2
```

Some columns of the report are left out here. A is the draft and B is the edit.

| Case                     | Score, A / B (B - A) | Verdict                                |
| ------------------------ | -------------------- | -------------------------------------- |
| `pipeline-status/poll`   | 0.25 / 1.00 (+0.75)  | helped (+0.75, 95% +0.29..+0.75)       |
| `pipeline-status/failed` | 1.00 / 1.00 (+0.00)  | within noise (+0.00, 95% −0.43..+0.43) |
| Suite                    | 0.63 / 1.00 (+0.38)  | helped (+0.38, 95% +0.06..+0.59)       |

- **`poll`.** The draft called the tool once and answered `running` in all five runs. The edit called it twice and answered `success` in all five. The draft still scores 0.25 because one of the four checks asks only whether the skill loaded.
- **`failed`.** Both versions answered `failed` in all five runs. `within noise` is the right label for that: nothing changed that the runs could show.
- **Cost.** 20 agent runs cost $0.048 in all, and each took 3 to 4 seconds.

What this does not show: how the skill does with other prompts, with a real GitLab, or with another model.

## Make your own

[Quick start](quick-start.md) takes you from an empty folder to a first comparison. [Read the report](guides/read-the-report.md) explains the verdicts, and how large a change has to be before five runs show it.
