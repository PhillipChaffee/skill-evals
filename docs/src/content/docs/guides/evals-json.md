---
title: Use an evals.json file
description: Run the evals/evals.json of the agentskills guide with skill-evals, unchanged.
---

If you followed the agentskills guide [Evaluating skills](https://agentskills.io/skill-creation/evaluating-skills), your skill already has an `evals/evals.json`. `skill-evals` reads it as it is. Each entry of its `evals` list is a case.

```json
{
  "skill_name": "csv-analyzer",
  "evals": [
    {
      "id": 1,
      "prompt": "Find the top 3 months by revenue in data/sales_2025.csv and make a bar chart.",
      "expected_output": "A bar chart of the top 3 months by revenue.",
      "files": ["evals/files/sales_2025.csv"],
      "assertions": [
        "The chart shows exactly 3 months",
        "Both axes are labeled"
      ]
    }
  ]
}
```

In `skills/csv-analyzer/evals/evals.json`, this entry is the case `csv-analyzer/1`:

```bash
npx skill-evals validate
npx skill-evals explain csv-analyzer/1
npx skill-evals score --case 'csv-analyzer/*'
```

## What each key becomes

| Key               | In the case                                                                                                                                                                          |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `skill_name`      | The case's `targets`.                                                                                                                                                                |
| `id`              | The last part of the case's id. Text or a whole number, and unique in the file.                                                                                                      |
| `prompt`          | The prompt.                                                                                                                                                                          |
| `expected_output` | `expected`, which is a note and is not scored. An entry with no assertions is graded on it instead.                                                                                  |
| `files`           | Files copied into the workspace before the run.                                                                                                                                      |
| `assertions`      | One pass-or-fail [judge check](judged-checks.md) each, all with the same weight, so the score is the share that passed. `expectations`, the name that skill-creator uses, works too. |

Any other key has no effect, and one warning names them all.

An assertion that is not text, such as an object with a `type`, is an error. With `--lenient` it is left out with a warning, and the score covers only the assertions that are left.

## Where the files go

A path in `files` may start from the skill's folder, as in the guide, from `evals/`, or from `evals/files/`. The file must be inside `evals/`.

- When the prompt names one path that ends in the file's name, the file goes there. Above, the prompt says `data/sales_2025.csv`, so that is where the agent finds it.
- Otherwise it goes to its path below `evals/`, without a leading `files/`. If the prompt does not name that path, a last line, `Input files: …`, is added to the prompt.

`npx skill-evals explain` shows where each file goes.

## What the judge sees

Each assertion is judged on the final answer, the transcript, the files that the run created or modified, and the input files. An assertion fails when it is false, only partly true, or not shown by that material.

A judge that runs in a harness cannot open images. If your assertions are about a chart or a screenshot, [judge over the API](judged-checks.md#judging-over-an-api), which sends up to 20 of them:

```bash
npx skill-evals score --case 'csv-analyzer/*' --judge-api anthropic
```

The judge cannot see a file that the agent wrote outside its workspace.

## When to write a case folder

An entry has only judged assertions. For a check that a pattern or a command can decide, for a multi-turn conversation, or for a mock MCP tool, [write a case](write-a-case.md). Case folders and an `evals.json` can be in the same `evals/` folder, and both run.
