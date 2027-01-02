# Recorded results

Each folder holds a comparison that was run with a real model, what it printed, and what you need to run it again. No suite picks these cases up: `skill-evals.config.json` at the root does not name them, and they are not in the npm package.

- [`pipeline-status`](pipeline-status/README.md) compares a first draft of one of the example skills with the current one. The change helped.
- [`ai-sdk`](ai-sdk/README.md) compares the skill that the `ai` package ships with no skill at all. The difference was within noise.

Your numbers will differ a little. Agents are not deterministic, and `--model haiku` names whatever model Claude Code maps it to on the day.
