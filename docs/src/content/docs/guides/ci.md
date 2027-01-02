---
title: Use it in CI
description: Fail a GitHub Actions job when one case gets worse, even if the average improves.
---

Run the [two pipeline cases](mock-an-mcp-tool.md) against `origin/main` and a branch you choose. Fail the job if the skill gets worse at reporting a failed pipeline.

## Protect one case

In `skills/pipeline-status/evals/failed/case.json`, set `minDelta` to 0. This case must match or beat its score on `origin/main`.

To require both checks to pass on every valid run, also set `minScore` to 1. [Set a pass bar](pass-bars.md)

## Set up the job

Start with the [CLI from the quick start](../quick-start.md#install). Install Claude Code in the same project.

```sh
npm install --save-dev @anthropic-ai/claude-code
```

Commit the skill, both cases, the shared tool, `package.json`, `package-lock.json`, and the CLI’s `.tgz` file. Make sure that `main` contains the original skill.

Add `ANTHROPIC_API_KEY` as a GitHub repository secret. Save this workflow on `main` as `.github/workflows/pipeline.yml`.

```yaml
name: Test the pipeline skill
on: workflow_dispatch
permissions:
  contents: read

jobs:
  pipeline:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
          persist-credentials: false
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm ci
      - name: Compare both cases with main
        env:
          ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
        run: |
          npx skill-evals run --a origin/main --b . \
            --case 'pipeline-status/*' \
            --harness claude-code --model sonnet --reps 5 \
            --out results --report md,html --yes
      - uses: actions/upload-artifact@v4
        if: always()
        with:
          name: pipeline-report
          path: |
            results/summary.json
            results/report.html
```

Review the branch, skill, and cases before you start the workflow. `--yes` lets the agent run without a confirmation prompt. [Safety](../safety.md)

A branch that does not change the skill has nothing to compare, so the command exits 2 and says that both sides hold the same skills. In a workflow that runs on every pull request, limit it to changes of the skill with a `paths` filter.

## Read the result

Run the workflow on your branch. If `poll` improves but `failed` drops from 1.00 to 0.50, the command exits 1. Download `pipeline-report` to see which check failed. [Exit codes](../reference/exit-codes.md)

## Resume in CI

To continue an interrupted job, save the full output folder between jobs. It holds what the agent printed, and anyone can download the artifacts of a public repository, so use private storage there: [what the result files hold](../safety.md#what-the-result-files-hold) says what is redacted. Restore it and replace `--out results` with `--resume results`. Keep the same model and case. [Run in parallel, resume and plan](jobs-resume-plan.md)

`--max-duration 15` stops new runs after 15 minutes. A budget stop returns exit code 4. A run that a rate limit, a crash of the harness or a stalled start ended is made again, up to twice by default (`--retries`). Each retry is paid for, and `--max-cost` counts it. A low score does not trigger a retry.
