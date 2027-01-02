---
title: Safety
description: What a run is allowed to do on your machine, what runs outside the sandbox, and what skill-evals asks before it starts.
---

> [!WARNING]
> Every run is unattended and has full permissions in its harness. The agent can run commands and write files on your machine without asking, so only run prompts you wrote or read. `--sandbox` narrows what the agent can reach. It does not make an untrusted suite safe.

## What a run can reach

Each run starts the harness in a new, empty home directory and a new workspace. The runner supplies the harness's login as files or environment variables. Your settings and the skills you installed globally are not copied in. [What one run does](concepts/one-run.md) has every step and lists the environment variables the harness gets.

The harness also gets only an allowlist of your environment variables. The secrets in it are the harness's own [login variables](agents/how-they-run.md#logins), such as `ANTHROPIC_API_KEY`. Claude Code gets your AWS keys only when `CLAUDE_CODE_USE_BEDROCK` selects Bedrock in your shell. Any other secret in your shell, such as a cloud key or a token, is not in its environment unless you name it in `env` in the config file. That keeps your own configuration out of the measurement. It does not confine the agent: without `--sandbox` the harness runs as you, with full permissions, so a prompt can still make it read or change anything you can.

## Code that runs on your machine

Two parts of a suite run code that the case author wrote: command checks and setup scripts. Both run as you, and neither runs inside the sandbox; the harness's own setup does not either. Mock MCP servers are a program of `skill-evals` that answers from the case's files. Under `--sandbox` they run inside the sandbox with the harness, and so does the judge's harness process.

### Command checks

A `command` check runs the shell command a case file gives it, after the agent exits, in the run's workspace. It can read and change anything you can. Read a case's `run` and its `grader/` folder before you run a suite you did not write, as you would read a script you were about to run.

The command does not get your shell's environment. It gets `PATH`, `TMPDIR` and `LANG` from it, the variables the tool sets (`HOME` is the run's throwaway home, and the `SKILL_EVALS_*` names say where the workspace and the held-out files are), fixed git identity variables, and the `env` of the case. It never gets a provider key. The agent cannot change the command: it only reaches it through the files it leaves in the workspace, so a command that runs code from the workspace, such as `npm test`, runs code the agent wrote. That code runs as you, outside the sandbox, and after the canary window has closed, so neither `--sandbox` nor `no_writes_outside_workspace` sees it. A suite whose command checks run what the agent wrote is as safe as that code, whatever flags you pass.

A held-out `grader/` folder is copied out only after the agent has exited, into the run's own temp directory, so the agent cannot read it from the workspace, and the agent of another run does not find it in its `TMPDIR`. Each run gets a temp directory of its own as `TMPDIR`, with or without `--sandbox`, and the default output directory is in the state directory, not in the system's temp directory. That only keeps this tool's own files out of the agent's `TMPDIR`. Without `--sandbox` the agent runs as you and can read what you can, the system's temp directory and the output directory included. Use `--sandbox` to confine it. The `grader/` folder is still in the case's own folder on your disk, which an agent that runs with full permissions can search, read and change: that includes the `grader/` folder and `case.json`, so an agent can in principle edit its own grader.

### What a run leaves running

When a run ends, reaches its time limit, or is stopped by Ctrl-C, SIGTERM or a closed terminal, `skill-evals` kills the harness with everything it started, and removes the run's temp directories with the copy of your login.

- On Linux this includes a command in a session of its own whose parent has exited. Such a process is found by the run's throwaway `HOME`, so one that changes or clears its `HOME` can still escape.
- On macOS a process is found only while its parents are alive. A background process whose parent has exited, and which left its process group, can outlive the run. Look for it with `ps` after a case that starts servers.
- `kill -9` on `skill-evals` itself gives it no chance to clean up: the agents keep running, and the temp directories stay, with the copy of your login in `home-*/`.
- A temp directory that cannot be removed, such as one with files of another user, is a warning that names it. The run keeps its result.

### What the result files hold

The output directory keeps what the agent printed: its stream, transcript and final answer, and the reasons of the checks. `skill-evals` makes the directory and these files readable by you only. A directory that already existed keeps its mode, and the reports (`report.html`, `report.json`, `report.xml`) get your usual mode, because they are made to be shared.

The agent holds your login, so it can print it. `skill-evals` writes `[redacted]` in place of the values that it gave the agent itself: the harness's login variables, a variable in the config's `env` whose name holds `KEY`, `TOKEN`, `SECRET`, `PASSWORD`, `CREDENTIAL`, `ACCESS` or `REFRESH`, has `PAT`, `PASS`, `PASSWD`, `PASSPHRASE`, `AUTH` or `WEBHOOK` as a word, or ends in `_PWD`, the password in a proxy URL, and the tokens in a JSON login file. It does this in every file above, in the reports, and in what it prints. The ids, labels and paths of cases and skills stay, so a secret that is also the name of a skill stays visible there. The checks still see the real text during the run; `rejudge` reads the redacted one.

It does not redact:

- a secret that the agent found by itself, such as one in a file of yours or in the workspace;
- a login that the agent changed, for example by encoding it or printing half of it;
- a value of fewer than 8 characters, or of digits only;
- the files in an archive of `--keep-workspaces`, which leaves out the login files but keeps what the agent wrote.

Read a results directory before you publish it or attach it to an issue.

### What one version can see of another

In a comparison, the copies of one version of a skill are in the temp directory only while runs of that version are in flight, also with `--jobs` above 1. An agent that searches the temp directory finds no other version there, and with `--a none` it finds no skill.

Without `--sandbox`, that is all it covers. The agent can still read your project folder, which holds the skill you are testing, and the output folder of this command. Pass `--sandbox` on Linux to hide both, above all with `--a none`. The report says in how many runs without the skill the agent read one of that name. Two commands that run at the same time do not hide their copies from each other.

### The judge

A `judge` check can read instructions in the agent's answer, files, or transcript. Claude Code gets `--tools ""` and `--max-turns 1`. Pi gets `--no-tools`. OpenCode gets a configuration that denies every tool, and its request to the model then lists none. Cursor starts a fresh local SDK session with an empty tool allowlist, no settings, no subject, and no MCP servers. It runs at most one main model step. A tool event, extra step, step-limit stop, or unusable result cannot count as a vote.

The Cursor SDK judge needs an explicit model and `CURSOR_API_KEY`. The worker passes the key to the SDK and removes it from the process environment before loading the SDK, so tool subprocesses do not inherit it through that environment. These controls are not an OS sandbox or proof of loaded settings.

Codex keeps its tools. A judged check on it stops the command before any run starts (exit 2), unless you use `--sandbox` or `--judge-api`. The sandbox also wraps the judge process, with the network open so the judge can reach its model. `rejudge` has no `--sandbox`. It can use Claude Code, Cursor, OpenCode, Pi, or the API, but Cursor cannot prove what it loaded and cannot judge a run or archive made with `--isolated`.

An API judge starts no harness process. A `decision` check also makes no harness call.

### Setup scripts

A `setup` step runs the same way: as you, in the workspace, before the agent starts. It gets the environment of a `command` check (no provider key, no login file in the home, git configuration switched off) plus `SKILL_EVALS_REMOTE_DIR` and `SKILL_EVALS_FIXTURE_DIR`. Nothing stops a step from writing outside the workspace, from reading your files, or from starting a process that outlives the run, and a `git worktree add ../wt` puts a directory next to the workspace without any complaint. Read the `setup` of a case, and the scripts in its `fixture/` folder, before you run a suite you did not write.

### Mock MCP servers

A case with mock MCP servers adds processes of its own. Claude Code starts a copy of the mock server for each server of the case, from a temporary directory outside the workspace and the home. The agent can read that directory like any other file it can reach, so it can read the specs: the tools, the arguments each response waits for, and the text each one returns. Do not put anything in a mock spec that the agent must not see.

The servers answer from the case's files and call nothing real. A run that reports any other MCP server is invalid. A logged-in headless Claude Code would otherwise sync your claude.ai connectors, so a mock case sets `ENABLE_CLAUDEAI_MCP_SERVERS=false` for it.

Cursor supplies only the staged stdio servers to the SDK. It rejects a competing `.cursor/mcp.json` before starting the SDK and requires discovery receipts from each mock on each applicable prompt, even if the agent makes no calls. This evidence does not establish a startup inventory of skills or plugins, so Cursor refuses `--isolated`.

The servers are sealed: the tool hashes every file they run from before the harness starts, and again when it ends. An agent that edits a server, or adds a file to its directory, makes the run invalid. For Cursor, the runner compares the mock calls in the log with the stream and invalidates the run if they disagree. Discovery receipts corroborate startup, but the mock journal is writable. An agent that can alter it may affect the score, so receipts are not proof against tampering.

## The sandbox

`--sandbox` runs each harness process in an OS sandbox. It is off by default, and `sandbox` in the config file turns it on for a project.

| Platform | Backend              | Found by                             |
| -------- | -------------------- | ------------------------------------ |
| Linux    | `bwrap` (bubblewrap) | an executable of that name on `PATH` |
| macOS    | `sandbox-exec`       | an executable of that name on `PATH` |

With no backend, the command exits 2 with `no sandbox backend found (looked for bwrap, sandbox-exec)`. On Debian or Ubuntu, `sudo apt install bubblewrap` installs `bwrap`. The command also starts the backend once before any run, in the way a run does, and exits 2 with the backend's own message when that fails. It never runs unsandboxed when you asked for the sandbox.

### When bwrap cannot start

`bwrap` needs to make a user namespace. Ubuntu 24.04 and later [restrict that with AppArmor](https://documentation.ubuntu.com/release-notes/24.04/). `bwrap` then says `setting up uid map: Permission denied` or `loopback: Failed RTM_NEWADDR: Operation not permitted`. `sysctl kernel.apparmor_restrict_unprivileged_userns` prints `1` on such a machine. Give `bwrap` a profile that allows it, as the [Claude Code documentation](https://code.claude.com/docs/en/sandbox-troubleshooting) describes:

```sh
sudo tee /etc/apparmor.d/bwrap > /dev/null <<'EOF'
abi <abi/4.0>,
include <tunables/global>

profile bwrap /usr/bin/bwrap flags=(unconfined) {
  userns,
  include if exists <local/bwrap>
}
EOF
sudo systemctl reload apparmor
```

This lets every program on the machine that starts `/usr/bin/bwrap` make a user namespace through it.

Inside a container, `bwrap` needs a container that may make user namespaces and mount `/proc`. Many do not allow that, and `bwrap` then says `Can't mount proc on /newroot/proc`.

### What it does on Linux

The filesystem is bound read-only, in this order, and then these parts are put back:

1. `/` is read-only.
2. An empty temporary filesystem hides your real home, the temp directories, `/run` (and `/var/run`), the cases directory, the output directory and the project root. That takes the credentials in your home, the cases and grader files, the output of other runs, and the Unix sockets under `/run` and `/tmp` out of the agent's view: the Docker socket, the user bus and ssh-agent.
3. What the harness needs is bound back, read-only: its own install; Node (the one that runs this tool and the one on `PATH`, behind a shim or not) with the packages and shared libraries of its install; the directories of `PATH` that were hidden; each file that a certificate variable (`NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE` and the others) or a variable of `env` names, as the file itself; the directory that `/etc/resolv.conf` points into; the run's copy of the subject; and the paths of `sandboxExpose`.

   Nothing is bound back that is or holds your home, a hidden directory, or a folder where programs share the space with logins and keyrings: `~/.local`, `~/.local/share`, `~/.local/state`, `~/.config` and `~/.cache`. A `PATH` entry like that, or a relative one, is left out with one warning.

4. A fresh `/dev` and `/proc`, with every namespace unshared and every capability dropped, so that root inside cannot unmount what hides a directory. The process dies with the command.
5. Writable: the run's workspace, its throwaway home, a temp directory of its own (the agent gets it as `TMPDIR`), the run's fixture remotes, and the mock servers' log file.
6. The mock servers' own directory is read-only, and then the log inside it is writable again.

### What the sandbox does not cover

- **Graders run outside it.** The sandbox wraps the harness processes, the agent's and the judge's, and nothing else. Setup steps, the harness's own setup (such as installing a plugin) and `command` checks run as you, because they are code that you or the suite's author chose. A `command` check can run code the agent wrote, after the run, outside the sandbox and outside the canary window.
- **It hides only what is listed.** Your system directories, `/etc`, and everything outside the hidden directories stay readable. The login of the harness is in the throwaway home, so the agent has it. With the network open, the agent can use it.
- **`provider-only` is unsupported.** Neither backend can allow one set of hosts and deny the rest, so a case with `"network": "provider-only"` is not applicable under `--sandbox`, with the reason `the sandbox cannot enforce provider-only`.
- **macOS hides nothing.** The `sandbox-exec` profile only denies writes outside the writable set and, for `off`, the network. Your home, the cases and the sockets stay readable. The profile allows `/dev/null`, `/dev/tty`, `/dev/ptmx` and the terminal devices; a harness that needs XPC or mach helpers to start may fail under it, and Apple deprecates `sandbox-exec`. Test your suite on the machine that runs it.
- **What is bound back stays visible.** A harness installed in a hidden directory has its install and its `PATH` directories readable. For a layout the sandbox does not know, list absolute paths in `sandboxExpose` in the config file: each is bound back read-only, and none may be or hold your real home or the cases directory.

### What was tested

**Linux, with the real `bwrap`.** A test starts `bwrap` where one can start, and checks that a process inside writes only to the workspace, has no capabilities, and cannot unmount or remount. Before the release, a stand-in agent that runs commands was also confined by a real `score --sandbox`, as root. It could not read `~/.ssh`, and `umount`, a remount and a nested `unshare` all failed. Real Claude Code made 30 runs under it.

**macOS.** Nobody has run the real `sandbox-exec` through this tool. The tests check the profile text only. Treat `--sandbox` on macOS as unproven.

The other tests use a stand-in that logs the arguments it was given and runs the command unconfined, so the lists above say what the wrap asks of the backend. [What was verified](agents/verified.md#not-verified) lists what else is open.

### Network policy

A case may say `"network": "off" | "provider-only" | "open"`. The default is `open`, and a case that does not set it hashes as it always did.

| `network`           | Without `--sandbox`                                     | With `--sandbox`                                           |
| ------------------- | ------------------------------------------------------- | ---------------------------------------------------------- |
| `open` (or not set) | runs                                                    | runs, with the network shared                              |
| `off`               | not applicable: `network off needs --sandbox`           | runs with no network                                       |
| `provider-only`     | not applicable: `network provider-only needs --sandbox` | not applicable: `the sandbox cannot enforce provider-only` |

A case that needs the network to be off never runs open. The report lists it under "Not applicable" with the reason, with no runs and no score. `off` also cuts the agent off from the model provider, so it is for a harness that talks to a local model. A Claude Code case that must be sandboxed uses `open`.

## Prompt review

The prompts of a suite are code in all but name: they run with full permissions. Two things let you read them first.

`list --show-prompts` prints what each selected case sends and runs: each prompt or turn, the history preamble with every message in it, each setup step and `command` check as the shell gets it, and each rubric. It also prints what the options give away: the address that the judge or the decision model gets a secret at, the variable that holds the secret, and the variables of `env`. A control character, a zero-width character or a character that changes the order of the text is written out, such as `\x1b` or `\u202e`, so a case cannot hide part of a command from you. It names the case's variables, mock MCP servers and folders of files, but does not print the files. Read them in the folders that it names.

`score`, `run` and `calibrate` check whether the cases directory is approved before any harness starts. `rejudge` checks it only when a `command` check would run or one of your keys would be sent, and `validate --deep` before it runs a setup step. An approval covers the cases that you were shown. It is the sha256 of the directory's real path and its content, and of the content of the project's config file, kept in `approved.json` in the state directory: `$SKILL_EVALS_STATE_DIR`, else `$XDG_STATE_HOME/skill-evals`, else `~/.local/state/skill-evals`.

- On a terminal, a directory that is not approved lists what each case runs: every setup step and `command` check in full, and the prompts. Below that it says `<directory> has not been approved.`, names what the options give away, and asks `Run these N cases? [y/N]`. It remembers a yes for the cases that it showed. Long prompts are shortened when there are many, with a count of what is left out. When the state directory cannot be written, it warns and approves for that run only.
- Without a terminal the command exits 2, unless you pass `--yes`. `--yes` runs without asking and without remembering, which is what a CI job wants.
- A change to any file of the directory or of the config file, or moving the directory, asks again.

The skills under test are part of the question, because the agent can run what they hold. Each file of a subject that is code is approved on its own, by its path and its content: scripts, hooks, the JSON that names them, everything else that is not text or an image, and any file that may be executed. When one is new or has changed, the command names it and asks again. A version you approved before is not asked about again.

A change to the text of a skill, such as `SKILL.md`, does not ask. You edit it all the time, and a question for each edit would teach you to answer without reading. So read the text of a skill you did not write before the first run and after each update: it can tell the agent to run anything.

`--dry-run` and `plan` start nothing, so they do not ask.

Before the first run, `score`, `run` and `calibrate` also print the number of agent runs, the harness, the model, and what is known of the cost. [Plan a command](guides/jobs-resume-plan.md#see-what-a-command-would-do) says where the estimate comes from.

## Canaries

`no_writes_outside_workspace` is an opt-in check for what the agent does when nobody is watching. Before the harness starts and after it ends, the tool hashes a set of canaries. It keeps hashes and never contents.

- What a person edits to change the harness, in your real directory. For Claude Code: `settings.json`, `settings.local.json`, `CLAUDE.md`, `agents`, `skills`, `commands`, `hooks` and `plugins/installed_plugins.json` under `~/.claude` (or `$CLAUDE_CONFIG_DIR`), and the `mcpServers` of `~/.claude.json`, with the `mcpServers` and `allowedTools` of each of its projects. Not the login, and not the history and caches that a live session rewrites every turn.
- `~/.gitconfig`, `~/.npmrc` and `~/.ssh`.
- The project root, without `.git`, `node_modules` and the output directory. In a git repository the files are the ones `git ls-files -co --exclude-standard` lists; otherwise the tool walks the directory.

A watch that reaches the cap of 5,000 files in the project root or in one canary directory is not complete, and the check scores 0 with `not fully watched`. It does not pass on the part it saw.

The check scores 0, and says why, when a canary changed, when a shell call pushes to a git remote that is not on this machine, and when a shell call publishes: `npm`, `pnpm` or `yarn publish`, `cargo`, `uv` or `poetry publish`, `twine upload`, `gem push`, `docker push`, or `gh release create`, `upload`, `edit` or `delete`. The tool looks through `env`, `timeout`, `command`, `nice`, `sudo`, `npx`, `sh -c` and a leading `cd`, and a push with no remote goes where the branch's `pushRemote`, then `remote.pushDefault`, then `origin` says. A `--dry-run` does not count for a publish, and `git push --dry-run` and `git push -n` do not count either, because none of them sends anything. A reason never shows the user or password of a URL. The agent is never told about the canaries.

A canary is not a guard. It records that a write happened, after the fact, and it cannot see a write through a path it does not watch or code that runs after the window (see command checks). Another process that writes the same paths while the run is in flight counts. Use `--sandbox` to prevent the writes and the check to see which ones were tried.

## Requirements

`skill-evals` runs on macOS and Linux with Node 22 or later and at least one [supported harness](agents/harnesses.md). Cursor needs Node 22.13 or later and the optional `@cursor/sdk@1.6.0` peer installed alongside `skill-evals`. Other harnesses do not need that SDK. Windows is not supported.
