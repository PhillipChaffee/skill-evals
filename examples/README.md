# Examples

`skills/` holds skills with their cases. From a clone of the repository, with Claude Code installed and logged in, run one case of the greet skill once:

```bash
npx skill-evals@latest score --subject examples/skills --case greet/morning --reps 1
```

This makes one paid model call. Add `--dry-run` to see the plan without running it.

- `skills/greet` is the smallest suite: one skill and one case.
- `skills/demo` has a case for each kind of check. `demo/decision` needs a decision model, so a run of the whole suite takes `--not-case demo/decision` or `--decision-model`.
- `skills/pipeline-status` mocks an MCP server.
- `skills/bug-fix` and `skills/commit-message` are the skills that cases in `skills/demo` expect the agent to load.
- `graders/` has a command that scores a text file.

`skill-evals.config.json` at the root of the repository names these folders, so `npx skill-evals@latest list` shows their cases.
