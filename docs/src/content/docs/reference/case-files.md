---
title: Case files
description: Paths, limits, and checks in a case directory.
---

A case ID starts with the skill name, followed by the path under `evals/`. For example, `skills/greet/evals/morning/` has the ID `greet/morning`. [Organize a suite](../guides/organise-a-suite.md)

## Files and directories

| Path         | Purpose                                                                                            |
| ------------ | -------------------------------------------------------------------------------------------------- |
| `prompt.md`  | The request the agent receives. A [multi-turn case](../guides/multi-turn.md) uses `turns` instead. |
| `case.json`  | The checks and options. A case needs at least one check, including any checks on individual turns. |
| `workspace/` | Files the agent starts with.                                                                       |
| `fixture/`   | Files for setup scripts. `SKILL_EVALS_FIXTURE_DIR` points to this copy during setup.               |
| `grader/`    | Files that command checks can read after the agent exits.                                          |
| `home/`      | Files for the agent's temporary home when `case.json` sets `"home": "home"`.                       |

`prompt.md`, `case.json` and the folders of a case may be links to another place in the same `evals/` folder. A link that leads out of `evals/` is an error, because [your approval](../safety.md) covers only what is in it.

`fixtures` lists shared folders in copy order. Later folders replace earlier files at the same path. The case's own `workspace/` comes last. [Shared fixture example](https://github.com/PhillipChaffee/skill-evals/tree/main/examples/skills/demo/evals/shared-fixture)

`setup` then runs its steps in order. A failed step makes the run invalid before the agent starts. File checks compare the final workspace with the state after setup. [Git setup example](https://github.com/PhillipChaffee/skill-evals/tree/main/examples/skills/demo/evals/setup-git)

## Limits

| Key              | Effect                                                                                                        |
| ---------------- | ------------------------------------------------------------------------------------------------------------- |
| `timeoutSeconds` | After this many seconds, the runner stops the agent. The default is 600.                                      |
| `onTimeout`      | A timeout makes the run invalid by default. `"score"` scores the work so far if the agent did any work.       |
| `maxTurns`       | Stops after this many main-agent turns when the harness can count them. The runner scores the partial answer. |

If the harness cannot count turns, `maxTurnsEnforced` is `false` and the time limit still applies. [What one run does](../concepts/one-run.md)

## Tool calls and answers

`output_contains` looks in the final answer. `tool_output_matches` looks in a tool's reply. In this example, `npm test` must appear in the shell call and `passed` in its reply.

```json
{
  "type": "tool_output_matches",
  "tool": { "kind": "shell", "inputMatches": "npm test" },
  "pattern": "passed"
}
```

`tool_order` checks which call came first. A `by` selector limits a check to a specific agent. [Tool order example](https://github.com/PhillipChaffee/skill-evals/tree/main/examples/skills/demo/evals/tool_order) · [Subagent example](https://github.com/PhillipChaffee/skill-evals/tree/main/examples/skills/demo/evals/by-agent)

`skill_loaded` detects a call to the skill tool or a read of the skill's `SKILL.md`. Only a load of the subject's own skill counts: a call that failed, or that loaded a skill the harness ships under the same name, does not. [Skill load example](https://github.com/PhillipChaffee/skill-evals/tree/main/examples/skills/demo/evals/skill_loaded)

## File checks

`file_matches` tests the contents of a file. A path can include a pattern such as `src/**/*.ts`. `quantifier` selects `any` or `all` matching files. [File matching example](https://github.com/PhillipChaffee/skill-evals/tree/main/examples/skills/demo/evals/file_matches)

`file_unchanged` detects edits, additions, and deletions. `files_changed_only` limits changes to the paths in `allow`. Use `"root": "home"` to inspect the agent's temporary home. [Check fields](checks.md)

## Commands after the run

A `command` check runs in the workspace after the other checks. This example runs a grader that the agent cannot see in its workspace.

```json
{
  "type": "command",
  "run": "node \"$SKILL_EVALS_GRADER_DIR/held-out.mjs\"",
  "expectExit": 0,
  "stdoutMatches": "^ok "
}
```

The command must exit with the expected code and meet the output conditions to pass. With `"scoreFrom": "stdout"`, its last nonempty output line supplies a score from 0 to 1.

Setup scripts and command checks run with your permissions outside the agent sandbox. Review them before you run the suite, including with `validate --deep`. [Safety](../safety.md) · [Command example](https://github.com/PhillipChaffee/skill-evals/tree/main/examples/skills/demo/evals/command)

## Case requirements

`requires` names a capability or an executable such as `bin:git`. If the harness lacks a requirement, the case has no score. A check with `"ifUnsupported": "skip"` can drop out of the score instead. [Capabilities](../concepts/capabilities.md)

`validate` reports unknown keys and warns about prompts that reveal the test. `explain` prints one case with its defaults. [Case file keys](checks.md#case-file-keys) · [Editor schema](config.md#json-schemas)
