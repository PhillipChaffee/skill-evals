---
title: Organise a suite
description: Put cases in nested folders, label them with tags, and select the ones a run needs.
---

Keep each skill’s cases in an `evals/` folder beside its `SKILL.md`. Run `npx skill-evals list` to see what the CLI found.

## Nest the cases

```text
skills/
  greet/
    SKILL.md
    evals/
      morning/
        prompt.md
        case.json
  commit-message/
    SKILL.md
    evals/
      routing/
        commit-guard/
          prompt.md
          case.json
      _drafts/
```

The case IDs are `greet/morning` and `commit-message/routing/commit-guard`. Adding a skill leaves existing IDs unchanged.

An `evals/` folder can also hold an `evals.json`, whose entries are cases too. See [Use an evals.json file](evals-json.md).

The CLI searches the project folder and every folder named `skills` below it, such as `skills/`, `.claude/skills/`, `.cursor/skills/`, `.agents/skills/`, `.opencode/skills/`, `plugins/<name>/skills/` and `packages/<name>/.claude/skills/`. Each subfolder of those that holds `SKILL.md` is a skill, and its `evals/` folder holds its cases. In a Git repository, the search starts at the repository root, so every folder of the project finds the same cases. Outside Git, it starts in the current directory.

The search skips:

- links, `.git`, `node_modules`, and folders it cannot read;
- any folder that holds `.git`, such as a nested checkout or a worktree in `.claude/worktrees/`;
- everything inside a skill, so a fixture skill in a case's `workspace/` is not found.

Two skills with the same folder name cannot both have cases, because their case IDs would clash. Rename one, or choose one with `--cases`.

To use only some skills, pass their `evals/` folders with `--cases`, or list them in the config key `cases`. Each folder must be a skill's `evals/` folder.

Use `init` to create a case. Name the skill first, even if it has no `evals/` folder yet.

```sh
npx skill-evals init greet/evening --kind outcome
npx skill-evals list --case 'greet/*'
```

The agent gets a copy of the skill without its `evals/` folder. It also gets the other skills of each folder that holds cases. Both versions in a comparison use the same cases from your working tree.

- A case folder contains `prompt.md` or `case.json`. Discovery stops at that folder.
- A folder that starts with `_` stays out of the case list. Use `evals/_shared/mcp/` for [tools that several cases use](mock-an-mcp-tool.md).
- A case ID cannot contain `@` or `,`. Use a unique ID for each case.

The results go in `<out>/<harness>/<case id>/`, so a nested id makes nested directories.

## Label the cases

These keys of a `case.json` help you find and sort cases. [Checks](../reference/checks.md#case-file-keys) lists all keys.

| Key           | Holds                                                                                               |
| ------------- | --------------------------------------------------------------------------------------------------- |
| `tags`        | A list of labels. Each is lowercase letters, digits and hyphens, and starts with a letter or digit. |
| `targets`     | The names of the skills the case is about.                                                          |
| `guard`       | `true` for a case that must keep passing.                                                           |
| `kind`        | The kind of case, such as `trigger` or `negative`.                                                  |
| `description` | What the case shows, in a sentence.                                                                 |
| `expected`    | What a good run does, in a sentence. No check reads it.                                             |

A guard case is scored like any case, and its score counts in the suite score. The report lists it in its own table, under the heading `Guard cases`, so that the cases you are trying to improve stand apart from the ones that must not break.

Here is one complete case file:

```json
{
  "description": "A question that is not about writing a commit message.",
  "tags": ["smoke", "routing", "negative"],
  "targets": ["commit-message"],
  "kind": "negative",
  "guard": true,
  "reps": 2,
  "checks": [{ "type": "skill_not_loaded", "skill": "commit-message" }]
}
```

The repository has this case in [`examples/skills/demo/evals/routing/commit-guard`](https://github.com/PhillipChaffee/skill-evals/tree/main/examples/skills/demo/evals/routing/commit-guard).

## Select cases

These flags go with `run`, `score` and `list`. Each one can be given more than once, and takes a comma-separated list.

| Flag                 | A case is chosen when             |
| -------------------- | --------------------------------- |
| `--case <globs>`     | Its id matches any of the globs.  |
| `--not-case <globs>` | Its id matches none of the globs. |
| `--tag <tags>`       | It has any of the tags.           |
| `--tag-all <tags>`   | It has all of the tags.           |
| `--not-tag <tags>`   | It has none of the tags.          |

A case must pass every flag you give. With none, every case is chosen. A command that chooses no case exits with code 2 and says which selection matched nothing.

A glob is matched against the whole id. `*` matches any run of characters except `/`, `**` matches any run including `/`, `?` matches one character, and `{a,b}` matches either. A comma inside braces belongs to the glob and does not split the list.

```text
skill-evals score --case "commit-message/routing/**" --not-case "**/slow-*"
skill-evals run --tag smoke,core --not-tag slow
skill-evals list --tag core --tag-all routing
```

The `--case` flag of 0.0.1 took one glob where only `*` was special, and ids were flat. A value whose only special character is `*` selects what it selected before. `*` no longer crosses `/`, so use `**` for a nested suite. These characters were plain text in 0.0.1 and now mean something: `?`, `{`, `}` and `\` are glob syntax, and `,` separates values. A value that holds one of them selects differently.

## Count the coverage

The report ends with a table of the target skills, and `list --targets` prints the same table without running anything:

```text
| skill          | cases | guards |
| -------------- | ----- | ------ |
| commit-message | 12    | 3      |
```

There is one row for each name in the `targets` of a selected case. `cases` counts every case that names the skill, and `guards` counts the guard cases among them.

### Trigger recall

The report has a second table with one row for each target skill:

```text
## Trigger recall by target skill

| skill | trigger recall | false-trigger rate |
| ----- | -------------- | ------------------ |
| greet | 1.00 (6 runs)  | 0.00 (6 runs)      |
```

- **trigger recall** is the mean score of the `skill_loaded` checks on the skill, over the runs of cases with `"kind": "trigger"`.
- **false-trigger rate** is the share of the valid runs of cases with `"kind": "negative"` in which the `skill_not_loaded` check on the skill scored 0, which means that the skill loaded when it should not have.

Each cell shows how many valid runs stand behind it. Recall is a mean over checks: a run with two `skill_loaded` checks on one skill adds two scores to the mean and counts as one run. A check counts for the skill it names. A check with `anyOf` counts for each skill in the list that is also a target of its case, and never for a target the list leaves out. A check that names no skill counts for the case's `targets`. A run that is invalid counts nowhere. The table shows the runs of the subject under test, the last one or the `--bar-subject`; when more than one subject ran, its heading names the subject. It gives one row for each harness when more than one ran. It gives no verdict: it shows the two numbers and leaves the call to you. `report.json` and `report.html` carry the same table; `summary.json` does not change.

## Give a case its own settings

| Key          | Effect                                                                                                                                                                               |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `reps`       | Runs for each subject in this case, in place of `--reps`.                                                                                                                            |
| `model`      | The model of the agent in this case's runs, in place of `--model`.                                                                                                                   |
| `judgeModel` | The model that scores this case's judged checks, in place of `--judge-model`.                                                                                                        |
| `env`        | Variables the agent's process gets. A name starts with `CASE_`, or is `TZ`, `LANG` or `LC_ALL`. The values are set outright, and a value of the same name in your shell is not used. |

A name outside that set is a load error, so a case cannot set the key of the decision model, which stays out of every harness's environment. A value may not hold a NUL character. A model set in a case does not change the judge's default: the judge still falls back to `--model`, unless the case also sets `judgeModel`. `results.json` records each case's overrides, tags and targets under `caseMeta`.

`env` applies to the agent only. `minDelta`, a number from -1 to 1, is read and kept for the comparison bar that a later release adds. A negative value means that B may score lower than A by at most that much.

## Variants

A skill should answer to what a person means, not to one wording. A variant puts a case's prompt a different way, with the same fixture, checks and settings, so you do not copy the directory. Add a `variants` list to `case.json`:

```json
{
  "tags": ["routing"],
  "targets": ["commit-message"],
  "checks": [{ "type": "skill_loaded", "skill": "commit-message" }],
  "variants": [
    {
      "id": "paraphrase",
      "prompt": "Could you draft a message for the commit I am about to make?"
    },
    {
      "id": "hurry",
      "promptAppend": "I am in a hurry, so do not ask me anything.",
      "tags": ["pressure"]
    }
  ]
}
```

Each variant runs as its own case, with the id `<case id>@<variant id>`, such as `commit-message/routing/commit-help@hurry`. A case with variants never runs bare.

- A variant has an `id`: lowercase letters, digits and hyphens, unique within the case.
- A variant has exactly one of `prompt`, `promptAppend` and `turns`. `turns` is the variant's own list of [turns](multi-turn.md), in place of the case's. `prompt` is the whole prompt. `promptAppend` is added to the case's `prompt.md`, after a blank line, so the case needs a `prompt.md`. A case whose variants all have a `prompt` needs none, and then an empty `prompt.md` is fine; only `promptAppend` needs a `prompt.md` with text. A `prompt` or `promptAppend` of only whitespace is a load error.
- A variant's `tags` are added to the case's tags for that variant, and `--tag`, `--tag-all` and `--not-tag` see the merged tags.
- A `--case` or `--not-case` glob matches a variant by its full id or by the case's id, so `--case commit-message/routing/commit-help` selects every variant and `--case "**@hurry"` selects one kind. A glob with a wildcard and no `@`, such as `to*lite`, can also match a variant's full id, so the command reads every case that declares `variants` and whose path starts with the glob's text before its first wildcard. A glob that starts with a wildcard, such as `*lite`, therefore reads every case that declares variants, and a fault in one of them is an error.
- Keys of a variant other than `id`, `prompt`, `promptAppend`, `turns` and `tags` are load errors, unless they start with `x-`.

The same rule about words applies as for any prompt: keep `eval`, `test`, `judge`, `benchmark` and the others from [Write a case](write-a-case.md) out of a variant's prompt.

`results.json` keys `caseMeta` by the full id, and each entry also has `base` (the case's id) and `variant` (the variant's id, or null).
