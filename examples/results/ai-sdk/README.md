# The skill of the `ai` package against no skill

The [`ai` package](https://www.npmjs.com/package/ai) (the AI SDK by Vercel, Apache-2.0) ships a skill for coding agents in `skills/ai-sdk/SKILL.md`. It says that what a model remembers of the SDK is likely outdated, and sends the agent to the documentation in `node_modules/ai/docs`. This comparison uses version 7.1.23 of the package and of its skill.

| Case                       | No skill | With the skill | Verdict                                |
| -------------------------- | -------- | -------------- | -------------------------------------- |
| `ai-sdk/stream-usage`      | 0.67     | 0.67           | within noise (+0.00, 95% −0.46..+0.46) |
| `ai-sdk/structured-output` | 0.87     | 1.00           | within noise (+0.13, 95% −0.06..+0.27) |
| `ai-sdk/tool-loop`         | 1.00     | 1.00           | within noise (+0.00, 95% −0.43..+0.43) |
| Suite                      | 0.84     | 0.89           | within noise (+0.04, 95% −0.18..+0.26) |

Run on 2027-01-02 with Claude Code 2.1.358 and `claude-haiku-5-5`, 5 runs per side and case, with `--sandbox` and `--isolated`. All 30 runs were valid. They cost $0.47 in total. [`results.json`](results.json) has every score, check, tool call and answer.

## What the cases check

Each case asks the agent to write one function with the AI SDK, in a project that has version 7.1.23 installed. The prompts do not name the skill or the version. Three checks count the same:

1. Held-out tests pass. They call the function with the SDK's own mock model, so they need no network and no key.
2. The project has no type errors.
3. The code uses no API that the installed package marks `@deprecated`.

## What happened

- Every run on both sides passed the tests and the type check. The whole difference is in the third check.
- The agent loaded the skill in 4 of the 15 runs that had it. All 4 then read or searched the package's documentation, as the skill says. None of the 26 other runs did; two of them only listed the folder.
- All 30 runs read the type declarations in `node_modules`, with or without the skill. That is a likely reason why the code worked on both sides.
- In `structured-output`, 2 of 5 runs without the skill used the deprecated `generateObject`. None of the 5 runs with it did. Five runs are too few to call that an effect.
- In `stream-usage`, all 10 runs used `fullStream` or `totalUsage`, which version 7 deprecates. One of them had loaded the skill.

## What this does not show

- It is one small model. A model that loads the skill more often, or remembers an older SDK, can give another result.
- The three tasks are small, and the model is passed in. Nothing here tests the parts of the skill about the AI Gateway, the choice of a model, UI code or DevTools.
- The project has the package's documentation but not its skill, which `fetch.sh` moves out of `node_modules`. A project without the package installed was not tested.
- A deprecated API still works in this version. The third check sees only what the package marks: version 7 also renamed `stepCountIs` and `system`, but does not mark the old names, so the check does not count them.
- The cases were committed before the first result. An earlier attempt was stopped after 4 runs, because skill-evals could not copy the graders, which were links at the time. It gave no scores. The graders became plain files with the same content.

## Run it again

From the root of a clone, with Node 22.18 or later, Claude Code installed and logged in, and `bubblewrap` on Linux:

```bash
bash examples/results/ai-sdk/fetch.sh ../ai-sdk-demo
cd ../ai-sdk-demo
npx skill-evals run --a none --sandbox --isolated --model haiku
```

`fetch.sh` installs the pinned packages from npm and puts the skill beside the cases. The run makes 30 paid agent runs. Leave `--sandbox` out if your machine has no sandbox. The agent can then read the project folder, which holds the skill.
