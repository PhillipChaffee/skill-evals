---
title: Verify the other harnesses on your machine
description: Step-by-step instructions to run Codex, Cursor, OpenCode and Pi once with a real model, capture their streams, remove what is private, and send back what you saw.
---

Only Claude Code was run with a real model. [What was verified](verified.md) lists what the other four harnesses were not shown to do. This page is how you close that gap on a machine that has `codex`, `cursor-agent`, `opencode` and `pi` installed and logged in. It is the part of Task 29 of the implementation plan that needs your machine.

You run each harness on three small cases at one rep each, so the cost is a handful of short model calls for each harness. Nothing on this page needs more than that. You do not need to understand the parsers. You collect files and fill in tables.

What you send back becomes parser fixtures and decides which capabilities each adapter may declare. A capability stays undeclared until a real run confirms it. This holds for `userInvoke`, `compact`, `historyNative`, `sessionStore` and `rulesReport` in particular; Claude Code was confirmed for the first four on 2.1.335.

## Before you start

You need:

- Node 22 or later, `git`, `tar`, and `bash`.
- `codex`, `cursor-agent`, `opencode` and `pi` on your `PATH`, each able to answer one prompt in print mode.
- A model name for each harness, and a way to log in that survives a new home directory. Each run starts in an empty home, so a login that lives in the system keychain may not follow it. If a harness fails with a login error, set its key variable and run the step again: `OPENAI_API_KEY` for Codex, `CURSOR_API_KEY` for Cursor, and the key of your provider for OpenCode and Pi. Write down which harnesses needed the variable. The table at the end has a place for it.

A harness that is not installed is skipped everywhere below. Write "not installed" for it and go on.

## Step 0: set up

Clone the repository, check out the branch you were given, and build it:

```bash
git clone https://github.com/PhillipChaffee/skill-evals.git
cd skill-evals
git checkout <the branch you were given>
npm ci
npm run build
```

Name the tool, a folder for everything you collect, and the model of each harness. The folder is outside the repository on purpose, so that nothing you collect is committed by mistake:

```bash
export REPO="$PWD"
skill_evals() { node "$REPO/dist/bin.js" "$@"; }
export OUT="$HOME/skill-evals-captures"
export MODEL_CODEX="<model id for codex>"
export MODEL_CURSOR="<model id for cursor>"
export MODEL_OPENCODE="<model id for opencode>"
export MODEL_PI="<model id for pi>"
model_for() {
  case $1 in
    codex) echo "$MODEL_CODEX" ;;
    cursor) echo "$MODEL_CURSOR" ;;
    opencode) echo "$MODEL_OPENCODE" ;;
    pi) echo "$MODEL_PI" ;;
  esac
}
mkdir -p "$OUT"
```

Run every command below from the root of the repository, in the same shell. The function and the variables are gone when you close it.

Check that the three cases load, which costs nothing:

```bash
skill_evals validate --cases test/real/skills/greet/evals --subject test/real/skills
```

It must print `3 cases, 0 problems, 0 warnings`. If it does not, stop and send back its output.

## What the three cases are

The cases are in `test/real/skills/greet/evals`. Do not edit them. The skill that the first one needs is in `test/real/skills/greet`.

| Case          | Prompt                                            | What it checks                                                                       | Capability it shows                                                         |
| ------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------- |
| `trigger`     | Use the greet skill to give me a greeting.        | The harness loaded the `greet` skill, and the answer holds its sentence.             | How each harness shows a skill load, and the loaded report.                 |
| `file-output` | Create `greeting.txt` with one fixed line.        | The file exists, the agent created it, and it holds the line.                        | Tool calls that write a file, their outputs, turns, and durations.          |
| `subagent`    | Start one subagent to read `notes.txt` and report | A subagent call was made, the answer holds the first line of `notes.txt` and `done`. | Subagents, and what a child agent's calls and text look like in the stream. |

Pi has no subagents, so the tool reports `subagent` as not applicable for it and runs two cases. That is the expected answer. Write it in the table and do not try to change it.

## Step 1: run `check --json` for each harness

This starts each harness once with a small prompt and prints what its adapter reports, as JSON:

```bash
for h in codex cursor opencode pi; do
  mkdir -p "$OUT/$h"
  skill_evals check --harness "$h" --model "$(model_for "$h")" \
    --subject test/real/skills --json --out "$OUT/$h/check-run" \
    > "$OUT/$h/check.json" || echo "check failed for $h"
done
```

Then read each file. The entry has these keys, and you need each in the tables below: `installed`, `ran` and `error` (did the probe run, and if not, why), `adapterStatus`, `capabilities` (one boolean for each capability: what the adapter declares today), `loaded` (what the harness reported as loaded), `pluginLoaded`, and the counts of skills, agents, rules, hooks and MCP servers that it saw. A `null` means that the harness cannot report it.

Also record the version of each program. The programs are named `codex`, `cursor-agent`, `opencode` and `pi`:

```bash
for p in codex cursor-agent opencode pi; do
  echo "$p: $("$p" --version 2>&1 | head -n 1)"
done | tee "$OUT/versions.txt"
```

## Step 2: run the three cases for each harness

One rep, and the workspace and the throwaway home kept so that you can read them. `--yes` answers the question that the tool asks about a cases directory it has not seen. `--max-duration 30` stops the command after 30 minutes; the cases take a few minutes at most:

```bash
for h in codex cursor opencode pi; do
  skill_evals score --harness "$h" --model "$(model_for "$h")" \
    --subject test/real/skills --cases test/real/skills/greet/evals \
    --reps 1 --keep-workspaces --yes --max-duration 30 \
    --out "$OUT/$h/run" | tee "$OUT/$h/report.md"
done
```

Read the exit code of each. 0 and 1 are normal, because a case that fails is a result. 3 means a run was invalid. That is a result too, and the reason is in `report.md`. 2 means that nothing ran: read the message, fix it (a missing key variable is the usual reason) and run that harness again. Do not retry a harness more than once.

## Step 3: capture the streams and the transcript files

Every run leaves these files under `$OUT/<harness>/run/<harness>/greet/<case>/`. The first label is `subject`, and the rep is 1:

| File                       | What it is                                                                                                                                           |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `subject1.stream.jsonl`    | Exactly what the harness wrote on its standard output. This is what becomes a parser fixture.                                                        |
| `subject1.transcript.json` | The same run in the one shape that every adapter produces. It shows what the adapter understood.                                                     |
| `subject1.final.md`        | The final text.                                                                                                                                      |
| `subject1.workspace.tar`   | With `--keep-workspaces`: the workspace, the seed, and the throwaway home. The harness's own session files are in `home/`. Login files are left out. |

Collect the files in one folder for each harness, and unpack each home to see what the harness kept. The unpacked homes go in a folder of their own, which you do not send:

```bash
mkdir -p "$OUT/send" "$OUT/unpacked"
for h in codex cursor opencode pi; do
  run="$OUT/$h/run/$h"
  [ -d "$run" ] || continue
  mkdir -p "$OUT/send/$h"
  for c in "$run"/greet/*/; do
    case_id=$(basename "$c")
    dest="$OUT/send/$h/$case_id"
    home="$OUT/unpacked/$h/$case_id"
    mkdir -p "$dest" "$home"
    cp "$c"subject1.stream.jsonl "$c"subject1.transcript.json "$c"subject1.final.md "$dest/"
    tar -xf "$c"subject1.workspace.tar -C "$home"
    (cd "$home" && find home -type f | sort) > "$dest/home-files.txt"
  done
  cp "$OUT/$h/check.json" "$OUT/$h/report.md" "$OUT/send/$h/"
done
cp "$OUT/versions.txt" "$OUT/send/"
```

Open `home-files.txt` for each case. It lists the files that the harness left in its throwaway home. A file there that holds the conversation (a `.jsonl` or `.json` file under a folder named `sessions`, `session`, `history`, `log` or `storage`) is the harness's session store. Copy it next to the stream, under the same relative path, and write that path in the table. A file of another kind, such as a database, is not for sending: write its path and its size in the table. If the harness left no such file, write "none".

```bash
# Example: one session file of Codex for the trigger case. Use the path from home-files.txt.
mkdir -p "$OUT/send/codex/trigger/session"
cp "$OUT/unpacked/codex/trigger/<path from home-files.txt>" "$OUT/send/codex/trigger/session/"
```

## Step 4: remove what is private

Run the sanitizer on the copies in `$OUT/send`, never on the originals in `$OUT/<harness>/run`. It replaces ids with `id-001`, `id-002` and so on, replaces home and temp directory paths with `/home/u`, and replaces anything that looks like a key or a token with `REDACTED`. It needs only `bash` and `node`. `-i` rewrites each file in place. A file that it has nothing to change stays as it was:

```bash
find "$OUT/send" -type f \( -name '*.jsonl' -o -name '*.json' -o -name '*.md' -o -name '*.txt' \) \
  -not -name versions.txt -print0 | xargs -0 scripts/capture-streams.sh -i
```

It prints how many ids, paths and secrets it changed. Run the check, which changes nothing, and look for what the patterns cannot know:

```bash
find "$OUT/send" -type f \( -name '*.jsonl' -o -name '*.json' -o -name '*.md' -o -name '*.txt' \) \
  -not -name versions.txt -print0 | xargs -0 scripts/capture-streams.sh --check && echo "nothing left to change"
grep -rniE "${USER:-no-user-name}|$(hostname)|@[a-z0-9.-]+\.[a-z]{2,}|password|secret" "$OUT/send" | head -n 40
```

The first command must print `nothing left to change`. Read what the `grep` prints: your user name, your machine name, an email address, or a word such as `secret`. Anything that you would not post in public, remove with an editor, and run the first command again.

## Step 5: fill in the tables

Make a copy of these tables in a file, and fill in one set for each harness. Use only these answers: `yes`, `no`, or `not exercised` (the three cases cannot show it). Always add the evidence: the file, and the event or line that shows it.

First, what the harness did:

| Question                                                                          | Answer | Evidence |
| --------------------------------------------------------------------------------- | ------ | -------- |
| Version (`versions.txt`)                                                          |        |          |
| Did `check` run, and what did `error` say if not?                                 |        |          |
| Did a keychain login survive the new home, or did you need a key variable? Which? |        |          |
| Did the `trigger` case pass? Which event shows the skill load?                    |        |          |
| Did the `file-output` case pass?                                                  |        |          |
| Did the `subagent` case pass, or was it not applicable?                           |        |          |
| Did the stream state a cost, tokens, and a duration?                              |        |          |
| Did the stream end with a final event, and which one?                             |        |          |
| Where are the harness's own session files in `home/`?                             |        |          |

Second, one row for each capability. The "Declared today" column is the value in your `check.json`, under `capabilities`. The column is there so that you can say where the real run disagrees with it:

| Capability      | Declared today | Where to look                                                                                                           | Observed | Evidence |
| --------------- | -------------- | ----------------------------------------------------------------------------------------------------------------------- | -------- | -------- |
| `subagents`     |                | `subagent`: the stream has a call that starts another agent, and the transcript has a `tool_call` of `kind` `subagent`. |          |          |
| `childCalls`    |                | `subagent`: transcript events whose `agent` is not `main`, and the stream says which agent made each call.              |          |          |
| `childText`     |                | `subagent`: transcript `text` events whose `agent` is not `main`.                                                       |          |          |
| `toolOutputs`   |                | Any case: a `tool_result` event with `output` text, joined to its call by `callId`.                                     |          |          |
| `assistantText` |                | Any case: `text` events of the assistant that are not the final answer.                                                 |          |          |
| `turnGrouping`  |                | Any case: two calls of one assistant message have the same `turn`. A `null` `turn` means no grouping.                   |          |          |
| `toolDurations` |                | `file-output`: a `durationMs` on a `tool_result`, or a time field of the call in the stream.                            |          |          |
| `skillListing`  |                | `check.json`: `skills` is a list. The stream or the report lists the skills at startup.                                 |          |          |
| `loadedReport`  |                | `check.json`: `loaded` names the plugins or skills that the harness loaded, and `pluginLoaded` is not `null`.           |          |          |
| `isolated`      |                | `not exercised`: it needs `loadedReport`, and no case here starts a run with `--isolated`.                              |          |          |
| `sessionStore`  |                | Step 3: a file under `home/` holds the conversation after the run.                                                      |          |          |
| `rulesReport`   |                | `not exercised`: no case here installs a rule. Write what `check.json` says under `rules`.                              |          |          |
| `rules`         |                | `not exercised`.                                                                                                        |          |          |
| `hooks`         |                | `not exercised`.                                                                                                        |          |          |
| `mcp`           |                | `not exercised`.                                                                                                        |          |          |
| `askUser`       |                | `not exercised`: no case asks the agent to ask a question.                                                              |          |          |
| `history`       |                | `not exercised`.                                                                                                        |          |          |
| `historyNative` |                | `not exercised`.                                                                                                        |          |          |
| `multiTurn`     |                | `not exercised`.                                                                                                        |          |          |
| `userInvoke`    |                | `not exercised`.                                                                                                        |          |          |
| `compact`       |                | `not exercised`.                                                                                                        |          |          |
| `clear`         |                | `not exercised`.                                                                                                        |          |          |
| `resume`        |                | `not exercised`.                                                                                                        |          |          |
| `sandbox`       |                | A property of the machine, not of the harness. Write the value in `check.json`.                                         |          |          |

Do not guess. When a row says `not exercised`, leave it so. It is an honest answer, and a later run can fill it in.

## Step 6: send it back

Send these, and nothing else:

1. The folder `$OUT/send`, which you made in step 3 and sanitized in step 4. Zip it with `cd "$OUT" && tar -czf send.tar.gz send`, and attach `send.tar.gz`.
2. Your filled tables, as a text file or in the message.
3. For each harness that failed, or that you could not run, the exact command, the exit code, and the last 20 lines of what it printed.
4. Anything that surprised you: a prompt that the harness asked for, a file it wrote outside the workspace, a case that took far longer than the others.

Do not send `$OUT/*/run` or `$OUT/*/check-run`: they hold your unsanitized originals. Do not send an API key, a login file, or the contents of your real home directory. If you are unsure about a file, leave it out and say so.
