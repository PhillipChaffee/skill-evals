# Changelog

## Unreleased

### Scores that 0.1.0 got wrong

- **A no-skill side that got credit for a skill.** `skill_loaded` counted a call for a skill that was not there and was refused. It also counted a skill of the same name that the agent ships itself. So a comparison with `--a none` could show too small a gain, or none.
- **A skill that got credit for being there.** With `--a none`, a passing `skill_loaded` raised the score of the skill's side, so a case could read `helped` when both sides gave the same right answer. A check that only one side can pass, or that one side cannot fail, is now left out of the score of both sides. The report still shows its counts, and says `not counted` and why.
- **Work in subagents, on Codex and OpenCode.** The calls of a subagent were missing. `tool_not_called` could pass for a tool that a subagent called, and the tokens and the cost left that work out.
- **A skill that was read with a shell command,** above all on Codex. `cat SKILL.md && npm test` was no load when the tests failed, and `find ... | xargs cat` never was. `cat SKILL.md > copy.md` was one, although the agent saw nothing. The output now decides: a load is a command that showed the agent the text.
- **The cost of multi-turn cases on Claude Code.** It was too high, because each turn's running total was added up. At six turns it was 4.8 times the real cost.
- **The cost of a multi-turn run that broke off.** The turns before the break counted nothing toward `--max-cost`, so the limit was never reached. They count now, and `costAtLeastUsd` in `results.json` has their sum.

`npx skill-evals rejudge <results>` scores saved runs again under the new rules and runs no agent. That corrects `skill_loaded` and `skill_not_loaded`, and leaves out the checks that only one side can pass. It cannot bring back what 0.1.0 did not record, so run multi-turn cases, and subagent cases on Codex and OpenCode, again.

### Breaking changes

- **`skill_loaded` and `skill_not_loaded` count only loads that worked.** The agent must have been given the skill under test. Set `"resolved": false` on the check to count refused calls too. `skillsLoaded` in `results.json` follows the same rule.
- **`rejudge` and `validate --deep` ask before they run the scripts of a case.** In CI, add `--yes`. `rejudge` asks nothing when no command would run and none of your keys would be sent.
- **Everyone is asked for approval once more.** An approval now covers the code files of the skill, as well as the cases that you were shown. A case that `--case` left out is asked about when you first run it.
- **The skill under test is what Git would ship.** In a Git repository that is the tracked files, and new files that are not ignored. Ignored files are left out with a warning. To bring one back, list it under `subjectInclude` in the config file. Outside Git, dependency folders and `.env` files are left out. The stored hashes changed, so `--resume` runs older results again.
- **A git ref gives every file that the commit tracks.** That includes the files of its submodules and those that `.gitattributes` marks `export-ignore`, and `export-subst` changes nothing. In 0.1.0 such a skill was missing on side A only, so an unchanged skill read as a gain. A submodule with skills that was never fetched stops the command. `tar` is no longer needed for it.
- **A comparison leaves out cases with nothing to compare.** A case whose only check is that the skill loads is not run against `none`, or against a version without the skill. It is listed with the cases that are not applicable. `run` exits 2 when no other case is left. Measure loading with `score`.
- **`run` exits 2 when both sides hold the same skills.** It used to pay for a comparison of a skill with itself. In CI, run it only when a skill changed, or pass `--allow-identical`.
- **The default agent changed when several are installed.** The order is now Claude Code, Cursor, Pi, OpenCode, Codex. If you have Pi and Claude Code and want Pi, pass `--harness pi`.
- **`--resume` with another judge exits 2** and leads to `rejudge`, which scores the recorded runs and starts no agent. It used to pay for every agent run again, without a word.
- **`--retries` is 2 by default.** It was 0. Only a rate limit, a crash of the agent or a start that stalled is tried again, never a low score. Each retry is paid for. Pass `--retries 0` for the old behavior.
- **Codex reads `CODEX_API_KEY`.** `OPENAI_API_KEY` never signed it in, and is no longer passed to it.
- **AWS keys reach only Claude Code,** and only with `CLAUDE_CODE_USE_BEDROCK` set. For Pi or OpenCode on Bedrock, list the `AWS_*` names under `env` in the config file.
- **`file_count`, `agent_dispatched` and `asked_user` refuse `"min": 0` without a `max`.** Such a check passes every run. Remove it, or set a `max`.
- **`stdoutMatches` and `stdoutLacks` no longer see the last newline.** Remove it from a pattern that asks for it.
- **`no_writes_outside_workspace` finds more pushes,** such as `git push 2>&1`. A run that passed in 0.1.0 can fail.
- **Intervals are wider when every run of a side has the same score.** Five passes against five failures is now `-1.00, 95% −1.00..−0.39`, where 0.1.0 claimed no doubt at all. With six or more runs, a few close verdicts become `within noise`.
- **`agents=only:` and `agents=except:` match an agent's name,** not the name of its file.
- **A link in a case that leads out of its `evals/` folder is an error.** Copy the file into the folder.
- **A case cannot bring its own `.pi/agent/settings.json`.**
- **Result folders can be read only by you.** A CI step that runs as another user needs its own access. Reports keep the usual permissions.
- **`report.xml` is red** when `--min-delta` is missed or the command stopped early.
- **`agentTokens` in `results.json` has no `output`.** Claude Code does not report it in full.

### Security

- As root, an agent could leave `--sandbox` with `umount`. Every capability is now dropped.
- With Node installed in `~/.local` or `~/bin`, `--sandbox` left logins and keyrings in the home readable. It no longer does.
- The approval question shows every setup step and command check in full, the prompts, and the folders of files that they can run. Control characters are written out. It names each URL that gets one of your keys. Long prompts are shortened when there are many, with a count of what is left out.
- The approval question names scripts without an extension too, and any file that starts with `#!`. An edit to one is asked about.
- A run gets a copy of your login without the refresh token and without the logins of MCP servers. A run can no longer sign you out of your own agent.
- Logins that the tool gave the agent are replaced by `[redacted]` in result files, reports and output. That holds for the free text of a run, also where JSON, HTML or a URL writes a login with other characters. The ids, labels and paths of cases and skills stay, so `--resume`, `rejudge` and `show` find the runs of a skill that is called what a password is.
- Variables named `PAT`, `PASS`, `PASSWD`, `PASSPHRASE`, `AUTH` or `WEBHOOK`, alone or as a word of a longer name such as `GITHUB_PAT`, count as logins too, and so do names that end in `_PWD`.
- The judge's key can be set apart as `SKILL_EVALS_JUDGE_API_KEY`. The agent never gets it.
- An answer cannot close its own section of the judge's prompt and add a rubric.
- Ctrl-C, a timeout and the end of a run stop every process that the agent started, and delete the copy of the login. On macOS, a process that cut its ties to the run can stay. `kill -9` of skill-evals leaves everything behind.
- The release workflow publishes from a job that runs no code of the repository.

### Added

- A short report on a terminal. It has the scores, the verdicts and the command that shows why. The full report goes to `report.md` in the output folder. A pipe and a CI log still get the Markdown report.
- With no agent installed, the message says where to get one.
- `init` without `--kind` says what each kind is for. `skill-evals test`, `eval`, `compare` and `bench` lead to `run`.
- A misspelled `checks` in `case.json` is named. An estimate of less than a cent says so.
- `show` prints both sides of a comparison. `--subject b` prints one.
- `--version`, `-v` and `-h`. A mistyped command or flag gets the closest name.
- `init --kind answer`, for a skill whose result is its text. `init` writes a case that names your skill.
- `run` and `score` print how many agent runs they will start, and what they will cost when earlier results can tell.
- The model that answered is in every record, in the report and in `diff`.
- The checks of each case are in `report.html`, with the reason for each failure. It can be read on a phone.
- `validate` reports each placeholder that `init` wrote and you did not replace. `run`, `score` and `plan` refuse such a case before anything is paid for.
- The report counts the runs without the skill whose agent found a skill of that name on your computer and read it. Before a comparison without `--sandbox`, one line says that the agent can find it.
- `diff` compares the cost and the time of one run, lists cases that only one side has, and names the harness.
- `validate` checks the values in the config file. It warns about skills named like one of the agent's own, and about patterns that cannot match.
- Pi and OpenCode can judge without `--sandbox`.
- The judge API is asked once, for free, before the first run. A wrong key or model stops the command before anything is paid for. Busy answers are tried again.
- The example skills `bug-fix` and `commit-message`.
- A results page with two real comparisons.

### Fixed

- **macOS with Claude Code.** A run cannot use the login in the Keychain. The command now stops before the first run and says what to do.
- Claude Code as root stops before the first run and says what to set.
- `run` with no flags finds your default branch whatever its name, and compares a skill that is not there yet with no skill.
- A clone of one feature branch is no longer compared with itself. The command says that it found no default branch.
- When a skill, a case or a setting changed, `--resume` says how many recorded runs it cannot use, and what changed, before it pays for them again.
- A project folder that has a `SKILL.md` at its top is a skill.
- A `.venv` or another ignored folder no longer stops a run, and neither does a file that changes meanwhile.
- The two versions in a comparison cannot see each other's copies.
- When `bwrap` cannot start, the error has its reason and the fix for Ubuntu 24.04.
- The agent's own error and exit code are in the message when a run fails.
- Codex runs see the descriptions of skills, so scores on Codex can change.
- A read of `SKILL.md` through `cd`, a variable, a loop or a pipe counts as a load.
- A slow pattern stops after ten seconds, and only that run is lost.
- A prompt of more than 100,000 bytes reaches Claude Code and Codex.
- A plugin that Codex or OpenCode cannot load stops the command before the first run.
- A case of several turns whose mock MCP server failed is an invalid run. It used to get a score.
- A case whose `grader/` folder is a link is scored. Every run of it used to be paid for and lost.
- `--max-cost` counts the cost of a run that could not be scored.
- A used-up allowance of the provider ends the run at once with the provider's message. OpenCode used to wait in silence until the time limit.
- When Git ignores a project's only `SKILL.md`, the error names the file.
- Names inside `node_modules` no longer set off the warning that a case may tell the agent that it is being evaluated.
- An error about evidence from Cursor names the rule that broke and the tool, such as `a call of tool "read" has no result`.
- A full disk, an unreadable `results.json` and a repository that Git refuses each give one clear line.
- TypeScript projects can use the package without `@types/node`.

## 0.1.0

If you come from 0.0.1, read [Migrate from 0.0.1](https://phillipchaffee.github.io/skill-evals/docs/guides/migrate-from-0-0-1/). It lists what changed for your cases.

### Breaking changes since 0.0.1

- Cases live in an `evals/` folder beside each `SKILL.md`, in any folder named `skills`. A project-level `evals/cases` folder is no longer read. Every case ID starts with the name of its skill.
- An unknown key in `case.json` is an error. `--lenient` allows it with a warning.
- A `grep` that mentions a `SKILL.md` no longer counts as a skill load.
- A file check whose `path` has `*`, `?` or `{` treats it as a pattern.
- Invalid runs exit 3. They used to exit 1, like a missed bar.
- The agent gets a short list of environment variables, not a copy of yours. Name others under `env`.
- Five runs of each side are the default. It was three.
- Cursor runs through the optional `@cursor/sdk@1.6.0`, not through the Cursor CLI.

### New in 0.1.0

- Verdicts: `helped`, `hurt` or `within noise`, each with a 95% interval. `calibrate` measures the noise of a suite.
- Comparisons of up to eight versions, and of one version with its hooks, rules, agents or some skills left out.
- Cases with several turns, a conversation before the prompt, variants of a prompt, setup steps and shared files.
- Checks of files, tool calls, their order and output, subagents, hooks and the transcript, and `command` checks that run your own scripts.
- Mock MCP servers.
- A judge that can see the transcript and the files, give pass or fail, and vote.
- `--sandbox`, `--isolated` and an approval before a case runs.
- `--jobs`, `--resume`, `--max-cost`, `--max-duration` and `--retries`.
- `init`, `validate`, `explain`, `show`, `plan`, `rejudge`, `diff` and `prune`.
- Reports in Markdown, JSON, JUnit and HTML, and one exit code for each kind of failure.
- JSON schemas for `case.json` and the config file, and a documentation site.

## 0.0.1

The first release. The runner comes from the `evals/` folder of [magic](https://github.com/PhillipChaffee/magic), where it scored that one set of skills.

- Run it in any project. The project is the git repository that holds the working directory, and the cases default to `evals/cases` in it.
- Score a plugin, a plain folder of skills, or `none`, which loads no skills and is the baseline for a comparison.
- Set defaults in an optional `skill-evals.config.json`.
- Use it from code with `evaluate`, `loadCases`, and `HARNESSES`.
- A prompt that starts with a dash reaches the agent in every harness.
- Windows is not supported.
- The package is written in TypeScript. It ships compiled JavaScript and type declarations, and still has no dependencies.

- A `decision` check asks a decision model a question about the final answer. The case sets what each allowed answer is worth, the model returns a probability for each answer, and the check's score is the expected value. All decision checks of a case go out in one request for each run.
- `--decision-model` and `--decision-url`, and `decisionModel` and `decisionUrl` in the config file, set the model and its endpoint. The client speaks Baseten's System One API and reads its key from `BASETEN_API_KEY`. It was written from the API's documentation. It has scored checks against bison-1 on a self-hosted deployment, and has not yet called Baseten's hosted API.
- `--decision-timeout <seconds>` and `decisionTimeout` in the config file set how long one request to the decision model may take. The default stays 60 seconds. A cold start of a self-hosted model can take that long.
- A decision reply whose probabilities were rounded to 6 decimals is accepted. The sum over the allowed answers may differ from 1 by 0.0000005 for each answer, where the limit was 0.000001 in total, which rejected three honest options that added up to 0.999999.
