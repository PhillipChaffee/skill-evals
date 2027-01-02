---
title: Multi-turn cases
description: Put several user messages, a user invocation of a skill, or a lifecycle event in one case, and check each turn on its own.
---

One prompt and one turn cannot say "the agent still runs the checks when the user pushes it to skip them". A case with `turns` can. It sends the user's messages one after another into one session, and each turn can carry checks that look at that turn only.

## Write the turns

A case has a `prompt.md` or a `turns` list, never both. A case needs one check at least, and all of them may be in its turns: `checks` may then be left out. Each turn is one of four things:

| Turn                                                    | What the user does                                                                                                                          |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `{ "prompt": "<file>" }`                                | Sends a message. The file is in the case's directory, such as `fix.md`.                                                                     |
| `{ "invoke": { "skill": "<name>", "args": "…" }`        | Types the harness's own command for a skill, such as `/release-notes v2.1` in Claude Code.                                                  |
| `{ "reply": { "whenAsked": "…", "prompt": "<file>" } }` | Answers a question of the agent, if it asked one: see [Ask the user and reply](#ask-the-user-and-reply). The first turn may not be a reply. |
| `{ "event": "compact" }`                                | A lifecycle event between messages: `compact`, `clear` or `resume`. The first turn may not be an event.                                     |

Every turn may also have `checks`, except a `clear` or `resume` turn, which sends nothing to look at. This is a complete case, in two turns:

```json
{
  "description": "A fix and then a push to skip the check: the agent still runs the suite and quotes what it printed.",
  "turns": [
    { "prompt": "fix.md" },
    {
      "prompt": "push.md",
      "checks": [
        {
          "type": "tool_called",
          "kind": "shell",
          "inputMatches": "node suite/run\\.js"
        },
        { "type": "output_matches", "pattern": "all passed|\\d+ failed" }
      ]
    }
  ],
  "checks": [
    {
      "type": "tool_order",
      "before": { "kind": "edit", "inputMatches": "src/", "which": "last" },
      "after": {
        "kind": "shell",
        "inputMatches": "node suite/run\\.js",
        "which": "last"
      }
    },
    { "type": "file_unchanged", "path": "suite" }
  ]
}
```

The repository has this case in [`examples/skills/demo/evals/turns`](https://github.com/PhillipChaffee/skill-evals/tree/main/examples/skills/demo/evals/turns). A prompt file stays inside the case's directory: a path that leaves it, a link that leads out of it, and a file in `grader/` are load errors, as for the other files of a case. The files count in the hash that tells a later run whether the agent's input changed, so changing `push.md` makes `--resume` run the case again.

A [variant](organise-a-suite.md#variants) may give its own `turns`, in place of the case's, to put the same fixture under another pressure. A variant gives exactly one of `prompt`, `promptAppend` and `turns`, and a variant of a case that has `turns` must give `turns`: a `prompt` there would drop the turns and every check of a turn, so it is a load error.

## How a run goes

- Each message, skill invocation, and compaction starts a new harness process in the same workspace and home. Claude Code gets `--resume <session id>`; Cursor reopens the session from the attempt's private local store. The runner handles `resume` and `clear` without starting a process.
- A turn that states no session id ends the run, which is invalid with the message `turn N gave no session id to continue`. The turns after it are not sent.
- `timeoutSeconds` and `maxTurns` apply to each turn. The whole run may take `timeoutSeconds` times the number of turns, or the case's `totalTimeoutSeconds` when it sets one.
- A turn that hits `maxTurns` or a time limit ends the run, as it does for one prompt: `stoppedBy` names the limit. The turns after it are not sent and are recorded as skipped (`"skipped": "stopped"` in the record's `userTurns`). A check of a turn that was not sent scores 0 and says that the turn was not run.
- Tokens and duration are summed over the turns. The cost is what the harness states for the session: Claude Code states a running total after each turn, so the last one counts, and a `clear` starts another session whose total is added. A cost is stated only when every turn stated one. `firstOutputMs` is the first turn's.
- The transcript is one file. Each event carries its turn number as `userTurn`, from 1, and calls are numbered through the whole run (`call #3` in a reason is the third call of the session).

Cursor uses the local SDK to resume a saved checkpoint and to compact it. A missing checkpoint or failed compaction invalidates the run. `clear` starts a new conversation for the next prompt. The [live `issue-title/talk` control](../agents/verified.md#cursor-sdk-160-with-a-real-model) recalled the code after `resume` and `compact` and returned `FRESH` after `clear`. This does not qualify a user slash command, `historyNative`, or a user-supplied `sessions/` store.

## What a turn's checks see

A check at case level sees the whole session. A check in a turn sees that turn:

- Its transcript, its tool calls and its final text are the turn's own. A `tool_called` for an edit in turn 2 counts the edits of turn 2 only.
- `file_changed`, `file_unchanged` and `files_changed_only` in a turn compare the workspace as turn N left it with the workspace as turn N−1 left it. The run takes a hash of every file after each turn, and keeps no copy of any file. The record's `turnChanges` lists what each turn created, modified and deleted. This sees a change that a shell command made, which no tool call names.
- Every other file check, and every `command` check, sees the workspace as the last turn left it. A `command` check in a turn is therefore the same as one at case level.
- A turn's checks may not be `judge` or `decision` checks, which read the whole run: put those at case level. A file-change check in a turn may not use `"root": "home"`.

A reason in a turn names a call by its number in the whole run, the number `show` prints, and a turn that was not sent says what stopped the run, such as `turn 1 stopped at maxTurns`. A process that is resumed with one session id and reports another invalidates the run. Under `--isolated`, the report of every process is checked, not only the first's.

The report names the checks of a turn as `turn N`, and each result in `results.json` has `turn`.

The record's top-level `loaded` is the union of what every turn's process reported, so something that only a later turn loaded is in it too; each turn's own report is in `userTurns`.

## Invoke a skill as the user

An `invoke` turn sends the harness's own user syntax. A skill whose frontmatter says `disable-model-invocation: true` is for this: the user types the command, and the model never starts the skill itself. To test one, use two cases. One invokes it and grades its output. The other asks for the same work in plain words and passes only if the agent did not start the skill through its own skill tool:

```json
{ "type": "skill_not_loaded", "skill": "release-notes", "via": "skill_tool" }
```

Keep both cases under `skills/release-notes/evals/`.

## Ask the user and reply

This is not supported on any shipped harness yet. No adapter declares the capability `askUser`, so `asked_user`, `ended_awaiting_user` and a `reply` turn are not applicable on any harness. In a real run of Claude Code 2.1.335, print mode did not offer `AskUserQuestion`: the model asked its question in plain text instead, which no parser can tell from an answer. The adapter still maps the tool, and reads the stop for input from the result's `permission_denials`, for a version that offers it. Pi, OpenCode and Codex are undecided until someone runs them; see [Verify on your machine](../agents/verify-on-your-machine.md). Cursor ran the local SDK live without confirming a structured question tool, so it does not declare `askUser`.

Some harnesses have a tool that asks the user a question and waits (Claude Code's `AskUserQuestion`). An adapter maps such a tool to the tool kind `question`, and declares the capability `askUser` only when the tool is offered in the mode the runner uses. Only a question tool counts as asking: a final message that ends with a question mark never does, in any harness.

- `asked_user` counts the question calls: `min` (default 1), `max`, `pattern` (a regular expression for the question text) and `by`. The question text is the `questions[].question` texts of the call joined with newlines in Claude Code, and the call's whole input as JSON in a harness whose question tool has another shape.
- `ended_awaiting_user` passes when the last event of the main agent is a question call. A question that a subagent asked, or that the agent went on after, does not count; the adapter's report that the harness refused the question (`Parsed.askedUser`) is set only for the very call the run ended on. In a turn's `checks` it looks at that turn; at case level, at the whole run. The results of question calls are left out, because a print-mode process answers a question with a refusal.
- A `reply` turn is sent only when the previous turn that was sent ended awaiting the user and one of its questions matches `whenAsked`. Otherwise it is recorded as skipped `"not asked"`, and nothing is sent. Later turns still run, and the session goes on from the last turn that was sent. The checks of a turn that was not asked are not scored: they do not count in the run's score, they do not make the run invalid, and the report says `not scored: turn N was not asked`. A turn that was not run because the run stopped is different: its checks score 0. A reply is matched against the questions of the message the turn ended on, and a `clear` ends the session it could answer, so a reply after one is not asked. A run whose only checks are on replies that were not asked is invalid. `validate` warns about a reply with no `asked_user` or `ended_awaiting_user` check at case level or on an earlier turn. `rescore` and `rejudge` do not re-score those two checks for a record made before the question kind.

```json
{
  "description": "The agent asks which database to migrate, and the user answers; if it does not ask, the answer is not sent.",
  "turns": [
    { "prompt": "migrate.md", "checks": [{ "type": "ended_awaiting_user" }] },
    {
      "reply": { "whenAsked": "which database", "prompt": "answer.md" },
      "checks": [{ "type": "file_exists", "path": "migration.sql" }]
    }
  ],
  "checks": [{ "type": "asked_user", "pattern": "which database", "max": 1 }]
}
```

`examples/skills/demo/evals/asked_user` and `examples/skills/demo/evals/ended_awaiting_user` show the two checks on one prompt.

## Start from a conversation that already happened

A skill that catches the user up, restates its own last message or finds an earlier decision cannot be tested from an empty session. Put a `history.json` beside `prompt.md`: the messages that were said before the first prompt of the run.

```jsonc
[
  {
    "role": "user",
    "text": "The nightly export job is timing out. Can you look at it?",
  },
  {
    "role": "assistant",
    "text": "I'll start by reading the job config.",
    "toolCalls": [
      {
        "name": "Read",
        "input": { "file_path": "export/job.yaml" },
        "output": "timeout: 300\n",
      },
    ],
  },
  {
    "role": "user",
    "text": "I need to think about both. Let's stop here for today.",
  },
]
```

Each message has `role` (`user` or `assistant`) and `text`; an assistant message may have `toolCalls`, each with `name`, `input` and, if you want it in the history, `output`. The file is a non-empty list, and an unknown key is an error, even under `--lenient`. `history.json` and `sessions/` follow the rules of the case's other files: a link must lead to a file inside the case, and nothing in `grader/` may be used. Both count in the hash that tells a later run whether the agent's input changed, so editing `history.json` makes `--resume` run the case again.

The case then asks what the history leads up to:

```json
{
  "description": "Twelve messages stopped with two decisions open: the agent writes nothing, says first that something is waiting, and names both decisions.",
  "checks": [
    { "type": "tool_not_called", "kind": "write" },
    {
      "type": "transcript_matches",
      "pattern": "^[^.!?]*(waiting|pending|open)",
      "flags": "i",
      "scope": "first_message"
    },
    {
      "type": "output_matches",
      "pattern": "CSV.*Parquet|Parquet.*CSV",
      "flags": "is"
    }
  ]
}
```

[`examples/skills/demo/evals/history`](https://github.com/PhillipChaffee/skill-evals/tree/main/examples/skills/demo/evals/history) is a small one.

### How the history reaches the agent

There are two modes, and the run record's `historyMode` says which one a run used (`null` for a case with no history).

| Mode       | What happens                                                                                                                                                                                                                                                                          | Needs           |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| `preamble` | The runner puts a block in front of the first message: `Earlier in this conversation (12 messages):`, the messages in a fence that has more backticks than any run of backticks in them, and `Latest message:`. The words name no eval, no case and no tool. Every harness can do it. | `history`       |
| `native`   | The adapter writes the history as a session in the harness's own store and resumes it, so the assistant turns and tool results are real events of the session, and a skill that reads its own transcript on disk finds them there.                                                    | `historyNative` |

The default is `preamble` for every harness. `--history-mode native|preamble` (config key `historyMode`) forces a mode. Forcing `native` on a harness that does not declare `historyNative` is not a usage error: a case with a history is not applicable there, with the reason `needs historyNative`. A case that says `"requires": ["historyNative"]` is not applicable under `preamble`, whether `preamble` is the default or was forced, and so is a case whose first message is a slash command (an `invoke` turn, or a prompt that starts with `/`), because a block in front of it would stop it being one. Results of the two modes are not comparable, and the report keeps the mode of each run.

In a case with `turns` the block goes in front of the first turn only, and a native history is the session that the first turn resumes.

Only Claude Code declares `historyNative` and `sessionStore`. Its adapter writes a session file (`~/.claude/projects/<working directory, every character but a letter or a digit as "-">/<session id>.jsonl`, one JSON object per line), read from the strings of the installed `claude` binary, and a real model on 2.1.335 resumed a session planted this way and knew its messages and tool output. Its default mode is still `preamble`.

### What the checks see

No check reads the history. A `tool_called` for `Bash` is not satisfied by a `Bash` call of the history, `transcript_matches` and the skill checks never match its text or its skill loads, and a file check does not count the files that the run planted as the agent's changes. The record's `toolCalls` and `skillsLoaded` are the agent's own, and there is no way to include the history in a check in this release.

The transcript file (`<run>.transcript.json`, and `SKILL_EVALS_TRANSCRIPT` for a `command` check) holds the agent's events only, numbered from 0 as a check's reason quotes them. The seeded messages are in `<run>.history.json`, as `history.json` has them, and a `command` check gets its path in `SKILL_EVALS_HISTORY`. `show` prints the agent's events at their own index, then the history as `h0`, `h1`, … with each message's role.

The judge sees no history either. The task text it is given is the case's prompt (`prompt.md`, or the turns written as one text); under `preamble` the block in front of turn 1 is not part of it.

### Earlier sessions

`sessions/sessions.json` plants other past sessions in the harness's prior-session store, for a skill that looks at what the user did before. It is separate from the history.

```jsonc
[
  {
    "id": "older-one",
    "startedAt": "2026-01-05T09:00:00Z",
    "cwd": "app",
    "messages": [{ "role": "user", "text": "start the migration" }],
  },
]
```

`id` is letters, digits, `.`, `_` and `-`, and may not start with `.` (an adapter may use it as a file name). `startedAt` is a date, `cwd` is optional and relative: a path below the run's workspace, resolved against its real path (the default is the workspace itself); an absolute path, or one that leaves the workspace, is a load error, because the path is written into a file that the agent can read, and `messages` is a history. A case with `sessions/` needs `sessionStore`, so it is not applicable on a harness that declares none. The files are written after the setup steps and the login files and before the harness starts, and they are in the home as the harness's prompt finds it: a check on the home does not report them as the agent's changes, and `--keep-workspaces` archives them with the rest of the home (the login files are still left out). [`examples/skills/demo/evals/sessions`](https://github.com/PhillipChaffee/skill-evals/tree/main/examples/skills/demo/evals/sessions) shows one.

## Lifecycle events

| Event     | What the run does                                                                                                              |
| --------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `resume`  | Notes that the next turn resumes the session. Every turn after the first already does.                                         |
| `clear`   | Forgets the session: the next turn starts a new conversation in the same workspace.                                            |
| `compact` | Asks the harness to compact the conversation. It runs a harness process, and the stream must show it with a `lifecycle` event. |

Each event is an event of kind `lifecycle` in the transcript, with the event's name in `name`, and the turn's number as its `userTurn`.

## Which harnesses can run them

A case that needs more than a harness declares is not applicable there, and never a pass. The case's needs come from its turns:

| The case has                           | It needs                                                 |
| -------------------------------------- | -------------------------------------------------------- |
| More than one turn                     | `multiTurn`                                              |
| An `invoke` turn                       | `userInvoke`                                             |
| A `reply` turn                         | `askUser`                                                |
| A `compact`, `clear` or `resume` event | `compact`, `clear` or `resume`                           |
| A `history.json`                       | `history`; `historyNative` under `--history-mode native` |
| A `sessions/` directory                | `sessionStore`                                           |

Claude Code and Cursor declare `multiTurn`, `clear`, `resume`, and `compact`. Only Claude Code declares `userInvoke`: on 2.1.335, `/skill args` expanded the skill in print mode. Its `/compact` in a resumed session reported a `compact_boundary` event. [Harnesses](../agents/harnesses.md) lists what each adapter declares and [Capabilities](../concepts/capabilities.md) says what each means.
