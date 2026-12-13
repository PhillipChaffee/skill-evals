---
title: Held-out prompts
description: Save some prompts for a separate run after you edit a skill.
---

Use some prompts to improve the skill. Save others to test the final version. These are _held-out prompts_.

To hold out a single prompt, [mark a variant](organise-a-suite.md#held-out-variants) with `"heldout": true`. For a whole group, give the skill a second folder.

## Keep a directory apart

```text
skills/greet/
  SKILL.md
  evals/
    morning/
      prompt.md
      case.json
  heldout/
    weekend/
      prompt.md
      case.json
```

The CLI finds `evals/` automatically. Register the other folder in `skill-evals.config.json`.

```json
{ "heldoutCases": ["skills/greet/heldout"] }
```

```sh
npx skill-evals score
npx skill-evals score --heldout
```

The first command runs `greet/morning`. The second also runs `heldout/weekend`.

### Ids with more than one directory

The skill name prefixes the cases in `evals/`. For extra directories, use distinct folder names. Keep each directory outside the others.

### What stays out of the agent's reach

The CLI omits both folders from the copy of the skill. `validate` checks all prompts. To include held-out cases in `list`, `plan`, `score`, or `run`, add `--heldout`.

## Read the gap

The report has a table with one row for each target skill (a name in the `targets` of a case):

```text
## Trigger recall by target skill

| skill | trigger recall (dev) | trigger recall (held-out) | gap   | false-trigger rate |
| ----- | -------------------- | ------------------------- | ----- | ------------------ |
| greet | 1.00 (6 runs)        | 0.67 (3 runs)             | +0.33 | 0.00 (6 runs)      |
```

- **trigger recall (dev)** is the mean score of the `skill_loaded` checks on the skill, over the runs of cases with `"kind": "trigger"` that are not held out.
- **trigger recall (held-out)** is the same over the held-out cases of that kind.
- **gap** is dev minus held-out. It is `n/a` when either side has no valid run. A large gap says that the skill has learned your prompts and not the task.
- **false-trigger rate** is the share of the valid runs of cases with `"kind": "negative"` in which the `skill_not_loaded` check on the skill scored 0, which means that the skill loaded when it should not have. It counts held-out and dev cases alike.

Each cell shows how many valid runs stand behind it. Recall is a mean over checks: a run with two `skill_loaded` checks on one skill adds two scores to the mean and counts as one run. A check counts for the skill it names. A check with `anyOf` counts for each skill in the list that is also a target of its case, and never for a target the list leaves out. A check that names no skill counts for the case's `targets`. A run that is invalid counts nowhere. The table shows the runs of the subject under test, the last one or the `--bar-subject`; when more than one subject ran, its heading names the subject. It gives one row for each harness when more than one ran. It gives no verdict: it shows the two numbers and leaves the call to you. `report.json` and `report.html` carry the same table; `summary.json` does not change.
