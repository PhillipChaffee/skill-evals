# A first draft against the current skill

The [pipeline-status skill](../../skills/pipeline-status/SKILL.md) asks a mock GitLab server for the status of a pipeline. The first draft, on `main`, asked once and replied. The working tree adds `If the status is running, call get_pipeline once more.`, and asks for the last status.

| Case                     | First draft | Current skill | Verdict                                |
| ------------------------ | ----------- | ------------- | -------------------------------------- |
| `pipeline-status/poll`   | 0.25        | 1.00          | helped (+0.75, 95% +0.29..+0.75)       |
| `pipeline-status/failed` | 1.00        | 1.00          | within noise (+0.00, 95% −0.43..+0.43) |
| Suite                    | 0.63        | 1.00          | helped (+0.38, 95% +0.06..+0.59)       |

In `poll` the server answers `running` and then `success`. The draft called once and answered `running` in 5 of 5 runs. The current skill called twice and answered `success` in 5 of 5. The draft's 0.25 is the check that the skill was loaded, which both versions pass. `failed` is a guard: the server answers `failed`, and both versions said so in every run.

Run on 2027-01-02 with Claude Code 2.1.358 and `claude-haiku-5-5`, 5 runs per version and case. All 20 runs were valid. They cost $0.05 in total. [`results.json`](../../../site/sample/results.json) has every score, check, tool call and answer. This is a small skill with a mock server and one model, so it shows how a comparison reads, not how skills behave in general.

## Run it again

From the root of a clone, with Claude Code installed and logged in:

```bash
bash examples/results/pipeline-status/setup.sh "$PWD" ../pipeline-status-demo
cd ../pipeline-status-demo
npx skill-evals run --model haiku
```

`setup.sh` makes a git repository with the draft on `main` and the current skill in the working tree. The run makes 20 paid model calls.
