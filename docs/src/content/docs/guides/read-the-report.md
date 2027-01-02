---
title: Read the report
description: Find a failed check and see what changed between two versions of a skill.
---

The [quick start](../quick-start.md) checks one answer. A score of `1.00` means the agent gave the exact greeting. A score of `0.00` means the answer differed.

## Find the reason for a score

```sh
npx skill-evals show results greet/morning
```

`show` lists the agent’s actions and each check’s score. Read the full answer in `results/claude-code/greet/morning/subject1.final.md`.

## Compare two saved runs

Compare the folders you saved [before and after the edit](write-a-case.md#run-both-cases-before-the-edit).

```sh
npx skill-evals diff before after
```

If you edited the skill, expect a warning that the revision differs. Check for other changes to the cases, model, or harness.

In this example, the new skill greets Mira by name but asks for a name when the user gives none.

| Case            | Before | After | What changed                             |
| --------------- | -----: | ----: | ---------------------------------------- |
| `greet/named`   |   0.00 |  1.00 | The agent now says “Good morning, Mira.” |
| `greet/morning` |   1.00 |  0.00 | The agent now asks “What is your name?”  |

The average stayed at 0.50. The original greeting broke. Inspect the first run after the edit.

```sh
npx skill-evals show after greet/morning --rep 1
```

Save each new run in a separate folder. [See what `diff` compares](rejudge-and-diff.md#compare-two-results).

<span id="verdicts-flake-and-discrimination"></span>
<span id="decide-whether-the-skill-helped"></span>

## Compare your edits with main

If your Git repository has the skill on its default branch, such as `main`, test both versions in one command.

```sh
npx skill-evals run --case 'greet/*' \
  --harness claude-code --model sonnet --reps 5 --out comparison
```

A is your local `main`, or whatever your [default branch](../concepts/subjects.md) is called. B is your working tree. The report subtracts A’s score from B’s. A change from 1.00 to 0.80 gives a difference of −0.20.

| Report label       | What it means                                                                                              |
| ------------------ | ---------------------------------------------------------------------------------------------------------- |
| `helped` or `hurt` | B scored higher or lower. The 95% interval excludes zero and the difference exceeds any calibration limit. |
| `within noise`     | The 95% interval includes zero, or the difference falls within the limit from calibration.                 |
| `too few runs`     | At least one side has fewer than five valid runs.                                                          |
| `n/a`              | One side has no valid run to compare.                                                                      |

If you mark a case with `"guard": true`, the report lists it under `Guard cases`. It still counts toward the average.

The interval comes from resampling the runs (a percentile bootstrap). Five runs that all pass do not prove that the sixth will, so where every run of a side has the same score, the report widens the interval by the [Wilson interval](https://en.wikipedia.org/wiki/Binomial_proportion_confidence_interval#Wilson_score_interval) of that side, on the scale of the scores that the case got. Five passes against five passes give `+0.00, 95% −0.43..+0.43`, and five failures against five passes give `+1.00, 95% +0.39..+1.00`. To narrow an interval, raise `--reps`.

Flake shows how often a check disagreed with its most common pass or fail result. When one side is `none`, discrimination shows whether the case distinguishes the skill from that baseline.

To fail a CI job when a case gets worse, [set a minimum for that case](pass-bars.md).

<span id="the-summary-and-the-report-formats"></span>

## Save a report

For the exit code and suite scores, open `comparison/summary.json`. To share a report, add `--report md,html` to the command above and open `comparison/report.html`.

<span id="what-resultsjson-records-about-the-command"></span>

[Report files](../reference/report-files.md) lists the formats, run records, and fields in `results.json`.
