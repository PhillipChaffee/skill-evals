---
title: Compare saved runs
description: Compare two sets of scores or apply new checks to saved answers.
---

If you change the skill, run the same cases again. If you change only a check, you can score saved answers again.

## Compare two results

Save each run in a separate folder with `--out`. [Write a case](write-a-case.md) uses `before` and `after`.

```sh
npx skill-evals diff before after
```

For each case, `diff` shows the change in score, and in the cost and duration of one run. It lists valid and planned runs and the checks that started or stopped passing.

- You can pass two folders or two `results.json` files.
- `diff` compares subjects with matching labels. If no labels match, it compares the last subject from each run and warns you.
- Two checks match only when every field is the same, with each default written out, so an edited check counts as a new one and a field set to its default value does not. Equal checks match by position. Only checks in both results count. A mean score of 0.50 or more counts as a pass for this list.

After a skill edit, expect a warning that the revision differs. Other warnings cover changes to models, harnesses, tool versions, case hashes, cases that only one side has, subject labels, or subject options.

Use `--strict` when you expect both runs to use the same revision.

```sh
npx skill-evals diff before after --strict
```

`--strict` returns exit code 2 for any warning, even an intended change to the skill. A drop in score alone returns 0. To fail on a drop, [set a pass bar](pass-bars.md) with `run`.

## Re-judge a directory

If you change a check, apply it to the [quick start](../quick-start.md) result.

```sh
npx skill-evals rejudge results --case greet/morning
```

`rejudge` reads the current cases and the saved transcripts. It leaves `results.json` and `results.jsonl` in place and writes `results.rejudged.json`. It prints a report. On a terminal that is a short one, with the full one in `report.rejudged.md`. When a case has command checks, they run again, so after you edit it `rejudge` asks for your [approval](../safety.md#prompt-review), or needs `--yes` without a terminal.

| Option                                                           | Effect                                                                     |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `--case <globs>`                                                 | Score only matching cases again. Keep the other records.                   |
| `--out reviewed`                                                 | Write `results.json`, `summary.json`, and reports to a separate directory. |
| `--judge-model`, `--judge-api`, `--judge-url`, `--judge-harness` | Change the judge. This can require new calls.                              |

Keep the original directory. The new reports still use its transcripts and archives. You cannot resume the new directory. Choose an output directory outside the original, with no `results.json` or `results.jsonl`.

`rejudge` uses the original judge by default. It starts a judge only when `judge-cache.jsonl` has no answer. It can add entries to this cache. If the earlier command used a custom API endpoint and the judge must be asked again, `rejudge` stops and names the `--judge-url` to pass: your key goes to that URL, and a results directory may come from someone else.

The original `meta` supplies `lenient`, `isolated`, and the decision model. If the record lacks the decision model, the configuration supplies it. Results from 0.0.1 cannot be read. Run those cases again.

The [exit code](../reference/exit-codes.md) reflects the new scores. `rejudge` can finish skipped checks after a budget stop. Harness errors, isolation breaches, and changes to the source still count.

### What is not re-scored

- If the prompt or another input changes, `rejudge` keeps the whole case and reports `the case changed beyond its checks`. The `inputHash` excludes checks, rubrics, and `grader/`.
- If the case disappears, no longer applies to the harness, or has an unreadable transcript or archive, `rejudge` keeps the original scores.
- If a check needs files and the run has no workspace archive, `rejudge` keeps the old score only when every field of the check is the same. A change to any field, even `weight`, makes it a new check. Writing out a field's default, such as `"expectExit": 0`, is no change. A new check has no score, with the reason that it is new or changed since the run, which makes the run invalid and gives exit code 3.

## Keep the files of a run

For file checks, commands, or judges that read files, save the workspace during the original run. You need `tar` on your `PATH`.

```sh
npx skill-evals score --subject ./skills --keep-workspaces --out results
```

The archive captures the files after the agent exits and before checks run. For example, `claude-code/restate/subject1.workspace.tar` contains these directories.

| Name         | Holds                                                                                          |
| ------------ | ---------------------------------------------------------------------------------------------- |
| `workspace/` | The workspace after the agent exits.                                                           |
| `seed/`      | The workspace as the agent started from it.                                                    |
| `remotes/`   | The run's bare remotes and linked worktrees. It is there only when the run had that directory. |
| `home/`      | The run's throwaway home, without the harness's login files.                                   |

`home-seed.json` records the original home file hashes. The archive excludes the grader, the harness login files, matching copies of login files of at least 32 bytes, and the packages that OpenCode downloads into its home. It never follows links in the home directory.

`results.json` records each archive’s path and size in `workspaceArchive`. `workspaceArchive.omitted` lists files that the archive skipped. Keep the archives for as long as you need to score those files again.
