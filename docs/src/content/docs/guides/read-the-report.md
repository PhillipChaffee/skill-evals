---
title: Read the report
description: Find a failed check and see what changed between two versions of a skill.
---

The [quick start](../quick-start.md) checks one answer. A score of `1.00` means the agent gave the exact greeting. A score of `0.00` means the answer differed.

## Find the reason for a score

```sh
npx skill-evals show results greet/morning
```

On a terminal, `run` and `score` print a short report: the scores, the verdicts, the checks that some run missed, and the command that shows why. The full report is `report.md` in the results folder. A pipe and a CI log get the full one.

`show` lists the agent’s actions and each check’s score. For a comparison it prints both sides; add `--subject b` for one. Read the full answer in `results/claude-code/greet/morning/subject1.final.md`.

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
  --harness claude-code --model haiku --reps 5 --out comparison
```

A is your local `main`, or whatever your [default branch](../concepts/subjects.md) is called. B is your working tree. The report subtracts A’s score from B’s. A change from 1.00 to 0.80 gives a difference of −0.20.

| Report label       | What it means                                                                                               |
| ------------------ | ----------------------------------------------------------------------------------------------------------- |
| `helped` or `hurt` | B scored higher or lower. The 95% interval excludes zero and the difference exceeds any calibration limit.  |
| `within noise`     | The runs cannot tell. The 95% interval includes zero, or the difference falls within the calibration limit. |
| `too few runs`     | At least one side has fewer than five valid runs.                                                           |
| `n/a`              | One side has no valid run to compare.                                                                       |

If you mark a case with `"guard": true`, the report lists it under `Guard cases`. It still counts toward the average.

The interval comes from resampling the runs (a percentile bootstrap). Five runs that all pass do not prove that the sixth will, so where every run of a side has the same score, the report widens the interval by the [Wilson interval](https://en.wikipedia.org/wiki/Binomial_proportion_confidence_interval#Wilson_score_interval) of that side, on the scale of the scores that the case got. Five passes against five passes give `+0.00, 95% −0.43..+0.43`, and five failures against five passes give `+1.00, 95% +0.39..+1.00`. To narrow an interval, raise `--reps`.

The report resamples the valid runs of each case 2000 times, with a fixed seed (`--seed`, default 1), so the same results give the same interval. The suite delta is the mean of the case deltas by weight, over the cases that have a score on both sides. The suite gets a verdict only when every case it covers has five valid runs on each side.

## What `within noise` means

It means that these runs could not tell the versions apart. It does not mean that nothing changed. Five reps, the default, are the fewest that get a verdict, and with pass/fail runs they show only a large change: 0 of 5 against 3 of 5 reads `helped`, and 1 of 5 against 4 of 5 reads `within noise`.

This table has the chance that a case that got worse reads `hurt`. The pass rate is the share of runs that would pass if you made very many.

| True pass rate | 5 reps | 10 reps | 20 reps |
| -------------- | -----: | ------: | ------: |
| 1 to 0.8       |   5.8% |    3.3% |   19.6% |
| 1 to 0.6       |  31.7% |   36.7% |   87.4% |
| 0.95 to 0.5    |  39.4% |   50.5% |   93.5% |
| 0.9 to 0.2     |  68.8% |   93.5% |   99.9% |
| 1 to 0         | 100.0% |  100.0% |  100.0% |

Use the default to find out whether a skill works at all. Use `--reps 20` for a smaller change, above all when one side passes every run: 10 reps help little there. `--case` keeps the cost down by running only the cases in question.

### With many cases, expect some false labels

Each case gets its own verdict, and each one can be wrong by chance. This table has the chance that a case that did not change still reads `helped` or `hurt`, and the chance that at least one of ten such cases does.

| True pass rate | One case, 5 reps | One of ten, 5 reps | One case, 20 reps | One of ten, 20 reps |
| -------------- | ---------------: | -----------------: | ----------------: | ------------------: |
| 0.95           |             0.2% |               1.8% |              0.0% |                0.5% |
| 0.9            |             1.0% |               9.7% |              0.9% |                8.7% |
| 0.8            |             3.8% |              32.4% |              4.0% |               33.7% |
| 0.5            |             6.1% |              46.5% |              4.0% |               33.6% |

Cases that nearly always pass give few false labels. Ten flaky ones give one in about a third of the reports. So judge an edit by the suite delta first. When one case stands out, run it again with `--case` and more reps before you act on it.

The suite interval is about the cases you have: runs are resampled within each case, never across cases. `helped` means better on these prompts. To learn whether the skill helps with other prompts, add cases that differ.

### Judged scores give more false labels

A [judge](judged-checks.md) that scores from 0 to 1 gives a slightly different number each time, and an interval from a few such numbers is too narrow. In a simulation with an unchanged case whose judged score is around 0.7 with a standard deviation of 0.1, the verdict was `helped` or `hurt` in 13.2% of comparisons at 5 reps, 8.6% at 10 and 6.0% at 20, where 5% is the aim. Use `"scale": "binary"` or more reps before you trust a close verdict on a judged case.

The numbers on this page come from `scripts/verdict-rates.mjs` in the [repository](https://github.com/PhillipChaffee/skill-evals/blob/main/scripts/verdict-rates.mjs), which runs the code that makes the verdicts.

## Other columns

Flake shows how often a check disagreed with its most common pass or fail result. When one side is `none`, discrimination shows whether the case distinguishes the skill from that baseline.

To fail a CI job when a case gets worse, [set a minimum for that case](pass-bars.md).

<span id="the-summary-and-the-report-formats"></span>

## Save a report

For the exit code and suite scores, open `comparison/summary.json`. To share a report, add `--report md,html` to the command above and open `comparison/report.html`.

<span id="what-resultsjson-records-about-the-command"></span>

[Report files](../reference/report-files.md) lists the formats, run records, and fields in `results.json`.
