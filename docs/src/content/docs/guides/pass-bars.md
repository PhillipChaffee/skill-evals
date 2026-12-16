---
title: Set a pass bar
description: Fail a command when a case or the whole suite scores below a minimum.
---

<span id="an-example"></span>

Require the [original greeting](../quick-start.md) to match in at least four of five runs.

```sh
npx skill-evals score --case greet/morning \
  --harness claude-code --model sonnet --reps 5 --min-score 0.8
```

Three matches give a score of 0.60. The command exits 1.

<span id="pass-bars"></span>

## Choose a minimum

A suite average can rise even when one case gets worse. To protect a specific task, set its minimum in `case.json`.

| Requirement                     | Whole suite       | One case in `case.json` |
| ------------------------------- | ----------------- | ----------------------- |
| Score at least 0.80             | `--min-score 0.8` | `"minScore": 0.8`       |
| Match or beat the earlier score | `--min-delta 0`   | `"minDelta": 0`         |

For example, keep this check in `skills/greet/evals/morning/case.json` when you [add a name](write-a-case.md).

```json
{
  "minScore": 0.8,
  "minDelta": 0,
  "checks": [
    {
      "type": "output_matches",
      "pattern": "^Good morning, and welcome to the day[.]$"
    }
  ]
}
```

`score` checks `minScore`. `run` checks B’s score and the change from A to B. If A scores 1.00 and B scores 0.80, B meets `minScore` but misses `minDelta`. Each harness must meet the minimum. A missing score fails.

<span id="delta-bars"></span>

## Require an improvement

To require an improvement of 0.05, use `--min-delta 0.05`. To allow a drop of up to 0.05, use `--min-delta=-0.05`. The equals sign lets the command read a negative number.

A delta needs two subjects. Use `run` for this comparison. With [three or more subjects](compare-variants.md), the last subject is under test unless you set `--bar-subject`.

## Measure the noise first

Scores can vary between runs of the same skill. In a Git repository, compare your working tree with itself to measure that variation. Then compare it with `main`.

```sh
npx skill-evals calibrate --subject . --case greet/morning \
  --harness claude-code --model sonnet --out calibration
npx skill-evals run --case greet/morning \
  --harness claude-code --model sonnet --noise calibration/noise.json
```

Calibration changes how the [report](read-the-report.md) labels a difference. The pass bar always uses the measured score or difference.
