---
title: Write a case
description: Add a case for a new feature and run it alongside your existing cases.
---

The [quick start](../quick-start.md) tests a morning greeting. Now let the user give a name. Keep `greet/morning` to catch changes to the original answer.

## Write the prompt and the check

Use the skill name followed by the new case name.

```sh
npx skill-evals init greet/named --kind outcome
```

Replace `skills/greet/evals/named/prompt.md` with this request.

```text
Use the greet skill to wish Mira a good morning.
```

Replace `skills/greet/evals/named/case.json` with a check for `Good morning, Mira.`

```json
{
  "checks": [{ "type": "output_matches", "pattern": "^Good morning, Mira[.]$" }]
}
```

<span id="the-authoring-loop"></span>
<span id="run-the-case"></span>

## Run both cases before the edit

Use `--case` to filter by case ID and `--cases` to choose which skill `evals/` folders to read. For example, `--cases skills/greet/evals --case 'greet/*'` still selects `greet/morning` and `greet/named`. The prefix is the skill folder name, even when only one folder is selected.

```sh
npx skill-evals validate --case 'greet/*'
npx skill-evals score --subject ./skills/greet --case 'greet/*' \
  --harness claude-code --model sonnet --reps 5 --out before
```

If the skill always gives the original greeting, `greet/morning` passes and `greet/named` fails.

## Edit the skill and run both cases again

Keep the header in `skills/greet/SKILL.md`. Replace the instructions below it.

```markdown
If the user gives a name, reply with "Good morning, <name>."
Otherwise, reply with "Good morning, and welcome to the day."
Omit the quotation marks.
```

```sh
npx skill-evals score --subject ./skills/greet --case 'greet/*' \
  --harness claude-code --model sonnet --reps 5 --out after
npx skill-evals diff before after
```

Expect a warning that the revision differs because you edited the skill. [Compare the scores](read-the-report.md#compare-two-saved-runs) for both greetings.

## Test when the agent picks the skill

To test whether the agent chooses `greet` on its own, give it a separate prompt such as `Give me a morning greeting.` Check which skill it loads.

```json
{ "checks": [{ "type": "skill_loaded", "skill": "greet", "resolved": true }] }
```

For Cursor, a read of the subject's own `SKILL.md` can supply activation evidence. Cursor does not report what it loaded at startup. A passing output or tool check does not show activation on its own: both arms can pass the [mock tracker lookup](mock-an-mcp-tool.md#cursor) even when only one arm reads a skill.

## Examples by task

| What you want to test                                                                       | Where to look                                                                        |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| <span id="what-the-agent-said-and-what-its-tools-returned">A tool call or its result</span> | [Tool and transcript checks](../reference/case-files.md#tool-calls-and-answers)      |
| <span id="commands-after-the-run">A command such as `npm test`</span>                       | [Command checks and grader files](../reference/case-files.md#commands-after-the-run) |
| <span id="mock-mcp-servers">Calls to an MCP tool</span>                                     | [Give an agent a mock tool](mock-an-mcp-tool.md)                                     |
| <span id="limits">A case that times out</span>                                              | [Time and turn limits](../reference/case-files.md#limits)                            |

[Case files](../reference/case-files.md) describes the files and options. [Checks](../reference/checks.md) lists every check type.
