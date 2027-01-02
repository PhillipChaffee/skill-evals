---
title: Compare variants of a subject
description: Switch parts of a kit off in a copy, run up to eight subjects in one command, and read one report with a delta for each.
---

A kit does several things at once: a hook injects context, skills route, rules steer, agents take parts of a task. When a case passes, you do not know which part did the work. A variant is the same subject with one part switched off. You run the kit and its variants side by side, and the report says what each part is worth.

## Name the variants

A subject is a directory, a git ref or `none`. After it, a colon and options make a variant:

```sh
skill-evals run --reps 5 --subjects \
  "full=.,no-hook=.:hooks=off,one-skill=.:skills=only:bug-fix"
```

`--subjects name=spec,name=spec,...` takes 2 to 8 subjects, each with a label. A label is lowercase letters, digits and hyphens, and starts and ends with a letter, so that a label and a rep number never read as another label. Labels are unique. A label may not be the id of a variant of any case in the suite, and may not be `hooks`, `rules`, `agents` or `skills`. `--subjects` replaces `--a` and `--b`; using both is a usage error. `--a` and `--b` stay, and keep the labels `a` and `b`.

| Option                 | What the copy loses                                                                                                                                                                                                                                            |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hooks=off`            | Hook configuration: for Claude Code, `hooks/hooks.json`, the files that the plugin manifest's `hooks` names, the `hooks` key of the manifest and of `.claude/settings.json`, and the `hooks` that a skill, a command or an agent declares in its front matter. |
| `rules=off`            | No rule is installed, even when the config names rules.                                                                                                                                                                                                        |
| `rules=on`             | The subject's rules are installed through the adapter, even where the harness would not load them from the subject. They are the config's `rules` and `instructionFile`, or the Markdown files of a `rules/` directory when the config names none.             |
| `agents=off`           | Every agent definition.                                                                                                                                                                                                                                        |
| `agents=except:<glob>` | The agent definitions whose name matches the glob.                                                                                                                                                                                                             |
| `agents=only:<glob>`   | The agent definitions whose name does not match the glob.                                                                                                                                                                                                      |
| `skills=only:<glob>`   | Every skill whose name does not match the glob.                                                                                                                                                                                                                |
| `skills=except:<glob>` | The skills whose name matches the glob.                                                                                                                                                                                                                        |

`except` removes the matches, for agents and skills alike, and `only` removes everything else. An agent's name is the one that the harness uses: for Claude Code, the `name` of its front matter, or the listed name such as `kit:review:critic`. A glob that matches nothing is a usage error that lists the names there are, and `hooks=off` or `agents=off` on a subject that has none prints a warning. Separate options with commas, as in `.:hooks=off,skills=only:magic-*`. An option applies to a git ref and to a directory alike. A glob is the glob of `--case`, and a comma inside braces belongs to it. An unknown option, an option given twice, and a contradictory pair (`rules=on` with `rules=off`, `skills=only` with `skills=except`, `agents=off` with `agents=except`) are usage errors that name the option. A `skills` option that leaves no skill is a usage error, and so is `none` with an option. An existing path that contains a colon is a path, and wins over the grammar.

Options change the copy that every run loads, never your source. The command's check that the source did not change still applies. The harness removes what it owns: an adapter needs `strip` for `hooks=off` and `agents`. Claude Code has it. A command whose harnesses include one without it is a usage error that names the harness. Skills are filtered by name for every harness, and `rules` goes through the adapter's `installRules`. The adapter walks every agent and skill directory that the plugin manifest names, and removes a link there by its name without following it. Where the harness reports the agents and skills it loaded, a run is invalid, with the reason "stripped but still loaded: <name>", when it reports one that the options removed, or when a hook still runs for an event that `hooks=off` removed the hooks of. A variant's revision is the hash of the copy after the options, and the run record, `results.json` and `meta` keep the options as text, so `--resume` never takes a run of another variant. `kit` and `kit:rules=on` may be the same runs under different keys, because `rules=on` leaves the export as it is when the config already names the rules; they are run twice. A resumed command whose options differ from the earlier command's warns once, and `diff` warns when a shared label has other options or another revision.

## Read the report

The first subject is the baseline. Every other subject has a delta, an interval and a verdict against it, under the rules in [Read the report](read-the-report.md): `helped`, `hurt`, `within noise`, or `too few runs` below five valid runs on a side. The table has one `Verdict <label>` column for each subject after the first, and the report one `Suite delta <label> against <baseline>` line for each. The discrimination table takes each subject against the subject whose spec is `none`, when there is one.

```text
| Case | Score, FULL / NO-HOOK / ONE-SKILL | Verdict no-hook | Verdict one-skill |
| bootstrap-ablation | 1.00 / 0.00 / 1.00 (...) | hurt (−1.00, 95% −1.00..−0.39) | within noise (+0.00, ...) |
```

Here the hook is worth the whole score. The case asks for two skills, and `one-skill` has only one of them. The check for the other skill is not counted, on any side, because `one-skill` can never pass it. The report shows its counts and says so. A [noise file](pass-bars.md#measure-the-noise-first) from `calibrate` makes these verdicts stricter: a delta no larger than its bound reads `within noise`. It can hide a real change, and it does not prove that a delta is real.

Every report format, `summary.json`, `diff` and `rejudge` handle any number of subjects. `results.json` keeps its shape for two subjects: `comparison` is B against A, and the new `comparisons` lists one entry for each subject after the baseline, with its `subject` and `baseline`.

## Set the bars

`--min-score`, `--min-delta` and a case's `minScore` and `minDelta` apply to the last subject. `--bar-subject <label>` moves them to another subject, and a label that does not exist is a usage error. A delta bar compares the bar subject with the baseline, so the baseline cannot be the bar subject when a delta bar is set.

```sh
skill-evals run --subjects "kit=.,lean=.:hooks=off" \
  --bar-subject lean --min-score 0.8 --min-delta 0.3
```

## A case that suits an ablation

A routing case grades whether the right skills loaded, which is what a hook or a change to a skill moves. Leave `none` out: it has no skills to load, so the case would have nothing to compare.

```json
{
  "description": "A bug report with two causes: the entry skill and the ranking skill both load.",
  "tags": ["routing", "ablation"],
  "targets": ["bug-fix", "triage"],
  "checks": [
    { "type": "skill_loaded", "skill": "bug-fix" },
    { "type": "skill_loaded", "skill": "triage" }
  ],
  "timeoutSeconds": 300
}
```

Five reps are the least that gets a verdict, and only a large change shows up with them. Each added subject also adds a verdict for each case that can be wrong by chance. [What `within noise` means](read-the-report.md#what-within-noise-means) says how many reps to use.

## Check what a harness can report

`skill-evals check --json` prints an array with one entry for each harness: `harness`, `installed`, `ran`, `error`, `adapterStatus`, `capabilities` (a boolean for every capability), `loaded`, `pluginLoaded`, and the counts `skills`, `agents`, `rules`, `hooksFired` and `mcpServers`. `ran` is null when the harness is not installed, and `error` says why a probe run was not a pass, such as a failed login. `loaded` always has every key of the shape. A count is `null` where the harness cannot report it. The table has the same columns. Use it to see, before an ablation, whether a harness reports the skills, agents and hooks that your variants switch off.
