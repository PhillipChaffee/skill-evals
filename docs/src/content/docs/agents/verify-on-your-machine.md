---
title: Verify harnesses on your machine
description: Step-by-step instructions to run Codex, Cursor, OpenCode and Pi once with a real model, capture their streams, remove what is private, and report what you saw.
---

Claude Code and Cursor ran real models. Codex, OpenCode, and Pi ran only a few cases with one, so a report from your machine is a real help. [What was verified](verified.md) describes the evidence. Use the SDK procedure below to repeat the Cursor qualification. For Codex, OpenCode, and Pi, skip to [Verify CLI harnesses](#verify-cli-harnesses).

## Verify the installed Cursor SDK

Use Node 22.13 or later and Bash on a disposable machine without real integrations. Start at the root of a clean checkout of the candidate commit with `npm ci` already run. Read the listed prompts before running inference. Do not edit the fixtures or switch models to turn a failed gate into a pass.

### Install the candidate and check selection

This block does not start inference or need a key. Run it in Bash. Keep the same shell for the next block.

```bash
set -eu
repo=$PWD
work=$(mktemp -d /tmp/cursor-verify.XXXXXXXX)
unset SKILL_EVALS_BIN_CURSOR
export SKILL_EVALS_STATE_DIR="$work/state"
npm run build
archive=$(npm pack --silent --ignore-scripts --pack-destination "$work")
npm install --prefix "$work" --ignore-scripts --no-audit --no-fund "$work/$archive" @cursor/sdk@1.6.0
cp -R test/cursor "$work/project"
bin="$work/node_modules/.bin/skill-evals"
real="$repo/test/real/skills/greet/evals"
shipped="$work/node_modules/skill-evals/examples/skills"
tracker=(--cases "$shipped/demo/evals" --case demo/mcp-mocks)
model=gemini-4-neon
flags=(--harness cursor --model "$model" --reps 1 --jobs 1 --retries 0 --max-invalid 0 --yes)

"$bin" list --cases "$real" --show-prompts
"$bin" list "${tracker[@]}" --show-prompts
(
  cd "$work/project"
  "$bin" list --show-prompts
  "$bin" validate --subject kit
)

dry=(score "${flags[@]}" --subject none "${tracker[@]}" --dry-run)
"$bin" "${dry[@]}"
rc=0
"$bin" "${dry[@]}" --isolated || rc=$?
test "$rc" -eq 2
rc=0
"$bin" "${dry[@]}" --max-cost 1 || rc=$?
test "$rc" -eq 2
```

The project copy is outside Git so the CLI finds its own config. `--cases` selects a skill's `evals/` folder. `--case` filters by a stable ID prefixed with the skill folder name. Before spending, confirm:

- The first listing selects `greet/file-output`, `greet/subagent`, and `greet/trigger`.
- The second selects only `demo/mcp-mocks`. The plain dry run plans one Cursor run for that case.
- The standalone project selects `issue-title/idle`, `issue-title/judged`, `issue-title/limited`, `issue-title/rules`, and `issue-title/talk`. Validation reports five cases and zero problems. A warning about the judged check's weight is expected: this control exists to test one judge vote.
- The two refusals name `--isolated cannot run with cursor` and `maxCost needs every harness to report its cost, and cursor does not`. A missing SDK or a bad case root is not the expected refusal.

### Run the live checks

Only continue when you have configured `CURSOR_API_KEY` in the shell on the disposable machine. Do not print the key. Stop if access is denied or the model is unavailable. A missing harness can return exit 0 from `check`, so verify its JSON row before proceeding.

```bash
test -n "${CURSOR_API_KEY:-}"
"$bin" check --harness cursor --model "$model" --subject none --json --out "$work/check" > "$work/check.json"
node -e 'const [r]=require(process.argv[1]); if(r?.installed!==true||r.ran!==true||r.error!==null) process.exit(1)' "$work/check.json"
"$bin" score "${flags[@]}" --subject test/real/skills --cases "$real" --out "$work/real"
"$bin" run "${flags[@]}" --a none --b test/real/skills --cases "$real" --case greet/trigger --out "$work/greet"
"$bin" run "${flags[@]}" --a none --b "$work/project/kit" "${tracker[@]}" --out "$work/tracker"
(
  cd "$work/project"
  "$bin" score "${flags[@]}" --subject none --not-case issue-title/rules --out "$work/controls"
  "$bin" run "${flags[@]}" --case issue-title/rules --a kit:rules=off --b kit:rules=on --out "$work/rules"
)
```

Read `results.json` in each output directory. Require the exact record counts below. Each record must be valid with no missing or skipped check. Sort each comparison by `subject` (`a`, then `b`).

- `real`: Three records, all scoring 1. `greet`: Two records with scores `[0, 1]`.
- `tracker`: Two records, each with check scores `[1, 1, 1]` and `subjectLoaded` and `costUsd` both null. A stages no skill and has no `skillEvents`. B stages only `issue-title`, with a resolved `file_read` at index 0. Check that the actual `SKILL.md` read returns the body containing `TIDAL_MARBLE_52`, and only B includes that marker in its final answer. Neither arm stages `demo`.
- In `tracker/cursor/demo/mcp-mocks/`, compare `a1` and `b1` artifacts. Each transcript must contain exactly one MCP call, `tracker.get_issue` with `{"id":"SHOP-7"}`, and its matching result. Each `.mock-log.jsonl` must contain one call with the same input and reply. No hidden call or `add_comment` is allowed. A passing lookup on both arms says nothing about skill activation.
- `controls`: Four records, all scoring 1. `idle` passes with a discovered server and no MCP calls. `limited` reads `label.txt` and has `stoppedBy: "maxTurns"`; its final wording does not matter. `judged` has one usable vote (`judge.calls: 1` and a passing judge check). `talk` has `resume`, `compact`, and `clear`, and answers exactly `IRIS-451` on turn 4 and `FRESH` on turn 6.
- `rules`: Two records with scores `[0, 1]`. Check that the off arm installs neither file and that the on arm installs both and answers with `BLUE-COVE` and `SAIL-17`.

### Review the capture

Keep the raw output and archive out of Git. Sanitize the B arm's worker stream into a new file:

```bash
scripts/capture-streams.sh "$work/greet/cursor/greet/trigger/b1.stream.jsonl" > "$work/cursor.review.jsonl"
scripts/capture-streams.sh --check "$work/cursor.review.jsonl"
```

Read the sanitized stream. Check that the successful read returned the skill body, and that the stream shows the assistant answer and a successful termination frame with token usage. Remove any private data the script missed. A failed, missing, or skipped observation does not qualify the candidate. A reviewed capture can replace `test/fixtures/cursor.stream.jsonl` after it passes the sanitizer check and the parser tests and fixture provenance are updated. One repetition demonstrates behavior, not statistical lift. This procedure does not qualify full `toolOutputs` or `--isolated`.

## Verify CLI harnesses

Run each installed CLI harness on three small cases at one repetition each. Collect the files and fill in the tables.

The results can become parser fixtures and establish which capabilities each adapter can demonstrate with a real model. Claude Code demonstrated `userInvoke`, `compact`, `historyNative`, and `sessionStore` on 2.1.335.

### Before you start

You need:

- Node 22 or later, `git`, `tar`, and `bash`.
- `codex`, `opencode`, and `pi` on your `PATH`, each able to answer one prompt in print mode.
- A model name for each harness, and a way to log in that survives a new home directory. If a harness fails with a login error, set `CODEX_API_KEY` for Codex. For OpenCode or Pi, set your provider's key and, unless it is an Anthropic or OpenAI key, add its name to `env` in `skill-evals.config.json`. Record which harnesses needed the variable.

A harness that is not installed is skipped everywhere below. Write "not installed" for it and go on.

### Step 0: set up

Clone the repository and build it:

```bash
git clone https://github.com/PhillipChaffee/skill-evals.git
cd skill-evals
npm ci
npm run build
```

Name the tool, a folder for everything you collect, and the model of each harness. The folder is outside the repository on purpose, so that nothing you collect is committed by mistake:

```bash
export REPO="$PWD"
skill_evals() { node "$REPO/dist/bin.js" "$@"; }
export OUT="$HOME/skill-evals-captures"
export MODEL_CODEX="<model id for codex>"
export MODEL_OPENCODE="<model id for opencode>"
export MODEL_PI="<model id for pi>"
model_for() {
  case $1 in
    codex) echo "$MODEL_CODEX" ;;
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

It must print `3 cases, 0 problems, 0 warnings`. If it does not, stop and [open an issue](https://github.com/PhillipChaffee/skill-evals/issues) with its output.

### What the three cases are

The cases are in `test/real/skills/greet/evals`. Do not edit them. The skill that the first one needs is in `test/real/skills/greet`.

| Case          | Prompt                                            | What it checks                                                                       | Capability it shows                                                         |
| ------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------- |
| `trigger`     | Use the greet skill to give me a greeting.        | The harness loaded the `greet` skill, and the answer holds its sentence.             | How each harness shows a skill load, and the loaded report.                 |
| `file-output` | Create `greeting.txt` with one fixed line.        | The file exists, the agent created it, and it holds the line.                        | Tool calls that write a file, their outputs, turns, and durations.          |
| `subagent`    | Start one subagent to read `notes.txt` and report | A subagent call was made, the answer holds the first line of `notes.txt` and `done`. | Subagents, and what a child agent's calls and text look like in the stream. |

Pi has no subagents, so the tool reports `subagent` as not applicable for it and runs two cases. That is the expected answer. Write it in the table and do not try to change it.

### Step 1: run `check --json` for each harness

This starts each harness once with a small prompt and prints what its adapter reports, as JSON:

```bash
for h in codex opencode pi; do
  mkdir -p "$OUT/$h"
  skill_evals check --harness "$h" --model "$(model_for "$h")" \
    --subject test/real/skills --json --out "$OUT/$h/check-run" \
    > "$OUT/$h/check.json" || echo "check failed for $h"
done
```

Then read each file. The entry has these keys, and you need each in the tables below: `installed`, `ran` and `error` (did the probe run, and if not, why), `adapterStatus`, `capabilities` (one boolean for each capability: what the adapter declares today), `loaded` (what the harness reported as loaded), `pluginLoaded`, and the counts of skills, agents, rules, hooks and MCP servers that it saw. A `null` means that the harness cannot report it.

Record the version of each CLI:

```bash
for p in codex opencode pi; do
  echo "$p: $("$p" --version 2>&1 | head -n 1)"
done | tee "$OUT/versions.txt"
```

### Step 2: run the three cases for each harness

One rep, and the workspace and the throwaway home kept so that you can read them. `--yes` answers the question that the tool asks about a cases directory it has not seen. `--max-duration 30` stops the command after 30 minutes; the cases take a few minutes at most:

```bash
for h in codex opencode pi; do
  skill_evals score --harness "$h" --model "$(model_for "$h")" \
    --subject test/real/skills --cases test/real/skills/greet/evals \
    --reps 1 --keep-workspaces --yes --max-duration 30 \
    --out "$OUT/$h/run" | tee "$OUT/$h/report.md"
done
```

Read the exit code of each. 0 and 1 are normal, because a case that fails is a result. 3 means a run was invalid. That is a result too, and the reason is in `report.md`. 2 means that nothing ran: read the message, fix it (a missing key variable is the usual reason) and run that harness again. Do not retry a harness more than once.

### Step 3: capture the streams and the transcript files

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
for h in codex opencode pi; do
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

### Step 4: remove what is private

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

### Step 5: fill in the tables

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

### Step 6: report it

[Open an issue](https://github.com/PhillipChaffee/skill-evals/issues) named after the harness and its version. Anyone can read an issue, so attach these and nothing else:

1. The folder `$OUT/send`, which you made in step 3 and sanitized in step 4. Zip it with `cd "$OUT" && tar -czf send.tar.gz send`, and attach `send.tar.gz`.
2. Your filled tables, in the text of the issue.
3. For each harness that failed, or that you could not run, the exact command, the exit code, and the last 20 lines of what it printed.
4. Anything that surprised you: a prompt that the harness asked for, a file it wrote outside the workspace, a case that took far longer than the others.

Do not attach `$OUT/*/run` or `$OUT/*/check-run`: they hold your unsanitized originals. Do not attach an API key, a login file, or the contents of your real home directory. If you are unsure about a file, leave it out and say so.
