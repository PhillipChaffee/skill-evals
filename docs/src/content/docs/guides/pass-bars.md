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

| Requirement          | Whole suite        | One case in `case.json` |
| -------------------- | ------------------ | ----------------------- |
| Score at least 0.80  | `--min-score 0.8`  | `"minScore": 0.8`       |
| Drop by at most 0.20 | `--min-delta=-0.2` | `"minDelta": -0.2`      |

For example, keep this check in `skills/greet/evals/morning/case.json` when you [add a name](write-a-case.md).

```json
{
  "minScore": 0.8,
  "minDelta": -0.2,
  "checks": [
    {
      "type": "output_matches",
      "pattern": "^Good morning, and welcome to the day[.]$"
    }
  ]
}
```

`score` checks `minScore`. `run` checks B’s score and the change from A to B. If A scores 1.00 and B scores 0.60, B misses both bars. If A scores 1.00 and B scores 0.80, B meets both. Each harness must meet the minimum. A missing score fails.

<span id="delta-bars"></span>

## Require an improvement

To require an improvement of 0.05, use `--min-delta 0.05`. To allow a drop of up to 0.05, use `--min-delta=-0.05`. The equals sign lets the command read a negative number.

## Choose how far a case may drop

A bar reads the measured scores. It does not ask whether the drop could be chance, so it can fail a case that the report calls `within noise`.

`"minDelta": 0` sounds like the natural bar, and it fails skills that nobody changed. An agent that passes 19 times of 20 passes one run fewer in B than in A about one time in five. This table has the chance that a bar fails the command, for one case whose runs pass or fail.

| True pass rate    | `minDelta` 0, 5 reps | -0.2, 5 reps | -0.2, 10 reps |
| ----------------- | -------------------: | -----------: | ------------: |
| 0.99, unchanged   |                 4.7% |         0.1% |          0.0% |
| 0.95, unchanged   |                18.0% |         1.8% |          0.7% |
| 0.8, unchanged    |                34.0% |        11.1% |          7.8% |
| drops 1 to 0.6    |                92.2% |        66.3% |         83.3% |
| drops 0.95 to 0.5 |                92.6% |        73.5% |         87.8% |
| drops 0.9 to 0.2  |                99.1% |        95.2% |         99.5% |

- **Allow one run.** At 5 reps, one pass/fail run is worth 0.20, so `-0.2` lets B fail one run more than A and no further. More reps make the same bar both quieter and sharper.
- **Count in runs when a case has several checks.** One missed check of three, in one run of five, moves the case by 0.07. There `-0.1` allows one such run.
- **Use `minScore` when you know what is good enough.** At 5 reps, `"minScore": 1` fails a case that passes 95% of the time in 22.6% of commands, and `"minScore": 0.8` in 2.3%.
- **Keep bars for the cases that matter.** Each bar can fail by chance on its own, so ten bars fail nearly ten times as often as one.

`npm run build && node scripts/verdict-rates.mjs` in the [repository](https://github.com/PhillipChaffee/skill-evals/blob/main/scripts/verdict-rates.mjs) prints these numbers from the code that makes the verdicts.

A delta needs two subjects. Use `run` for this comparison. With [three or more subjects](compare-variants.md), the last subject is under test unless you set `--bar-subject`.

## Measure the noise first

Scores can vary between runs of the same skill. In a Git repository, compare your working tree with itself to measure that variation. Then compare it with `main`.

```sh
npx skill-evals calibrate --subject . --case greet/morning \
  --harness claude-code --model sonnet --out calibration
npx skill-evals run --case greet/morning \
  --harness claude-code --model sonnet --noise calibration/noise.json
```

Calibration makes the labels in the [report](read-the-report.md) stricter: a difference that is no larger than the measured noise reads `within noise`. The pass bar always uses the measured score or difference.

Calibration costs as much as a comparison, and its bound is itself a noisy measurement. Take a case that passes 80% of the time and then drops to 20%.

| Reps | Mean bound | Bound is 0 | `hurt` without a noise file | `hurt` with it |
| ---- | ---------: | ---------: | --------------------------: | -------------: |
| 5    |       0.56 |      10.7% |                       51.0% |          34.3% |
| 10   |       0.43 |       1.2% |                       80.4% |          69.7% |
| 20   |       0.31 |       0.0% |                       98.1% |          95.2% |

So spend the runs on more reps of the comparison first. They find more real changes, where a noise file hides some.
