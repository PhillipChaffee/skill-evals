---
title: Use it from code
description: Test a skill from JavaScript or TypeScript and compare your edits with main.
---

Call `evaluate` from your project folder to score the skills in `./skills`.

```js
import { evaluate } from "skill-evals";

const result = await evaluate({
  subjects: ["./skills"],
  harness: "claude-code",
  model: "sonnet",
  reps: 5,
  minScore: 0.8,
  onRun: (run) => console.log(run.caseId, run.score),
});
process.exitCode = result.exit;
```

In TypeScript, install `@types/node`, because the example uses `process`.

## Compare your edits with main

In a Git repository, pass the baseline first. This example fails if the suite score drops. To protect one case, [set `minDelta` in its `case.json`](pass-bars.md).

```js
import { evaluate } from "skill-evals";

const result = await evaluate({
  subjects: ["main", "."],
  harness: "claude-code",
  model: "sonnet",
  minDelta: 0,
});
console.log(result.belowBar);
process.exitCode = result.exit;
```

## Read the result

| Field                  | Meaning                                                                                                  |
| ---------------------- | -------------------------------------------------------------------------------------------------------- |
| `suites`               | Scores by harness and subject. The default labels are `subject` for one version and `a` and `b` for two. |
| `belowBar`             | Cases and suites that missed a minimum.                                                                  |
| `invalid`              | Runs that did not count.                                                                                 |
| `partial` and `notRun` | Why the command stopped early and which runs it skipped.                                                 |
| `exit`                 | The [exit code](../reference/exit-codes.md) for the same command in the CLI.                             |

`evaluate` writes `results.json` and `summary.json`. Use `onFinal` to write your own report after `results.json`. If `onFinal` throws, both files record the error and the promise rejects.

An invalid option, case, or configuration file rejects the promise with `UsageError`. On SIGINT, SIGTERM or SIGHUP, the process exits with code 130 after cleanup.

## Other exports

- `loadCases(dir, glob)` reads and validates cases. Omit `glob` to read every case.
- `HARNESSES` lists adapters in the order the CLI tries them.
- `exitCodeOf(results, maxInvalid)` gives the exit code for saved results. `maxInvalid` is a fraction from 0 to 1. `EXIT` names the codes.

[API reference](../reference/api.md) · [Configuration](../reference/config.md) · [Report files](../reference/report-files.md)

In TypeScript, set `module` to `nodenext`, or `moduleResolution` to `bundler`. The older `node10` resolution does not find the types.
