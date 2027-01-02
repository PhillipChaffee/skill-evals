---
title: Results
description: Real comparisons with their numbers, what they cost, and what they do not show.
---

Two comparisons, one where the edit clearly helped and one where five runs could not tell. Both were made on 2027-01-02 on Linux, with Claude Code 2.1.358 and the model that it calls `haiku`, `claude-haiku-5-5`. The cost is what Claude Code reported.

## An edit that helps: pipeline-status

[`pipeline-status`](https://github.com/PhillipChaffee/skill-evals/tree/main/examples/skills/pipeline-status) is a small example skill. It looks up a GitLab pipeline through a [mock MCP tool](guides/mock-an-mcp-tool.md). In the `poll` case the tool answers `running` and then `success`. In the `failed` case it answers `failed`.

The first draft, on `main`, said this:

```text
Call get_pipeline with the project ID and pipeline ID.
Reply with only the status.
```

The edit adds `If the status is running, call get_pipeline once more.`, and asks for the last status.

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

The [recorded results](https://github.com/PhillipChaffee/skill-evals/tree/main/site/sample) have every check and answer.

What this does not show: how the skill does with other prompts, with a real GitLab, or with another model.

## A public skill against no skill: the AI SDK

The [`ai` package](https://www.npmjs.com/package/ai), Vercel's AI SDK, ships a skill for coding agents. The skill says that what a model remembers of the SDK is likely out of date, and sends the agent to the documentation inside the package. This comparison used version 7.1.23 of the package and its skill, with three small coding tasks.

Each task asks for one function. Three checks score it: tests that the agent never sees, a type check, and a search for APIs that the package marks as deprecated. The cases were committed before the first result.

```sh
npx skill-evals run --a none --sandbox --isolated --model haiku
```

| Case                       | Score, A / B (B - A) | Verdict                                |
| -------------------------- | -------------------- | -------------------------------------- |
| `ai-sdk/stream-usage`      | 0.67 / 0.67 (+0.00)  | within noise (+0.00, 95% −0.46..+0.46) |
| `ai-sdk/structured-output` | 0.87 / 1.00 (+0.13)  | within noise (+0.13, 95% −0.06..+0.27) |
| `ai-sdk/tool-loop`         | 1.00 / 1.00 (+0.00)  | within noise (+0.00, 95% −0.43..+0.43) |
| Suite                      | 0.84 / 0.89 (+0.04)  | within noise (+0.04, 95% −0.18..+0.26) |

- **The verdict.** `within noise` in every row. Five runs could not show that the skill helps, and they do not show that it is useless.
- **Why.** The agent loaded the skill in only 4 of the 15 runs that had it. Those 4 read or searched the package's documentation, as the skill asks. None of the other 26 runs did.
- **The tasks were easy without it.** All 30 runs passed the hidden tests and the type check. The whole difference is in the deprecated APIs: in `structured-output`, 2 of 5 runs without the skill used one, and 0 of 5 with it.
- **Cost.** 30 agent runs cost $0.47 in all, and each took 13 to 63 seconds.

What this does not show: how a larger model does, which may load the skill more often, or the parts of the skill that these three tasks do not touch.

The cases, the recorded results, the limits and the commands to repeat it are in [`examples/results/ai-sdk`](https://github.com/PhillipChaffee/skill-evals/tree/main/examples/results/ai-sdk).

## Make your own

[Quick start](quick-start.md) takes you from an empty folder to a first comparison. [Read the report](guides/read-the-report.md) explains the verdicts, and how large a change has to be before five runs show it.
