---
title: Report files
description: Files, scores, and exit status in the output directory.
---

`--out` names the output directory. Without `--out`, the command prints the path it chose.

## Files in a completed run

| File                                              | Contents                                                                    |
| ------------------------------------------------- | --------------------------------------------------------------------------- |
| `summary.json`                                    | The exit code, suite scores, missed thresholds, and counts of invalid runs. |
| `results.json`                                    | The run records, check scores and reasons, and details of the command.      |
| `results.jsonl`                                   | One line per completed run. `--resume` reads this file.                     |
| `claude-code/greet/morning/subject1.final.md`     | The first answer in the quick start.                                        |
| `claude-code/greet/morning/subject1.stream.jsonl` | The raw events for that run.                                                |

`run` uses `a1` and `b1` for the first run of each version. `summary.json` appears when the command ends, including after a budget stop or an interruption. A usage error produces no new summary.

## Report formats

`--report` accepts a comma-separated list. The default, `md`, writes Markdown to standard output. On a terminal it prints a short report instead, and writes the Markdown to `report.md`.

| Format  | File          | Contents                                                                                                                        |
| ------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `md`    | `report.md`   | On a terminal only: the full report as Markdown.                                                                                |
| `json`  | `report.json` | The summary, comparison method, and one entry per case, harness, and subject.                                                   |
| `html`  | `report.html` | A standalone page: the missed minimums, each case, and each check with the runs that passed it and why it failed.               |
| `junit` | `report.xml`  | Test results for CI. A missed minimum is a failure. Invalid runs above tolerance, and a command that stopped early, are errors. |

## Run records

`results.json` records the model, harness versions, subject revisions, and case hashes in `meta`. `comparison` holds the scores, differences, and verdicts for `run`. For `score`, `comparison` is `null`. [API result fields](api.md#results)

In `summary.json`, `partial` is `null` for a completed run. Other values are `budget`, `duration`, `interrupted`, or `error`. `belowBar` lists the thresholds the subject missed. [Exit codes](exit-codes.md)

## How scores add up

A run score is the weighted mean of its check scores. A case score is the mean of its valid run scores. The suite score is the weighted mean of the case scores. A weight defaults to 1.

For example, case scores of 0.50 and 0.65 with weights of 1 and 2 give a suite score of 0.60.

```text
(1 × 0.50 + 2 × 0.65) / 3 = 0.60
```

The report shows duration, tokens, and cost as medians over valid runs. The judge and decision model have separate totals. [Read the report](../guides/read-the-report.md)
