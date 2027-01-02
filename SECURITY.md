# Security

## Report a vulnerability

Report it in private: on the repository's [Security tab](https://github.com/PhillipChaffee/skill-evals/security), choose "Report a vulnerability". Say which version you ran, on which system, and the steps that show the problem. Please do not open a public issue for it.

Fixes go into the next release. Older releases get none.

## What to know before you report

skill-evals runs a coding agent with no one watching and with every permission the agent has. Without `--sandbox`, the agent can do what you can do on your machine. The setup scripts and `command` checks of a case always run as you. That is how the tool works, and [Safety](docs/src/content/docs/safety.md) describes it. So run only skills and cases that you wrote or read.

### In scope

- An agent under `--sandbox` on Linux that reads or writes what [Safety](docs/src/content/docs/safety.md#what-it-does-on-linux) says it cannot.
- A command that runs the code of a case or a skill without asking, when nobody approved that code.
- A login or an API key that ends up in a result file, in a report, or with a process that Safety says does not get it.
- A case that reaches files outside its `evals/` folder when it is loaded.
- A mock MCP server, a report page or an approval prompt that a skill or a case can use to attack the person who runs the tool.

### Not in scope

- An agent that does harm in a run without `--sandbox`.
- What `--sandbox` [says it does not cover](docs/src/content/docs/safety.md#what-the-sandbox-does-not-cover). On macOS it only blocks writes.
- A case whose scripts you approved and ran.
- Bugs in the coding agents themselves. Report those to their vendors.
