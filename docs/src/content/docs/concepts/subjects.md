---
title: Subjects
description: What a run loads, which is a plugin, a folder of skills, or nothing.
---

A subject is the version you test. `score --subject ./skills` tests the skills in one folder.

By default, `run` compares the default branch (A) with your working tree (B). Use `--a` and `--b` to choose other versions.

- **The default branch** is the one that the remote `origin` calls its default, else `main` or `master`, else, in a repository without a remote, the only local branch. Your local copy of the branch is used first, then `origin/<branch>`.
- **A new skill** that the default branch does not have is compared with no skill, and the command says so in one line. So is a project with no commit, or outside a git repository.
- **Two versions with the same skills** are a usage error before any run, because the difference would only be chance. Edit the skill, pass `--a HEAD~1` or `--a none`, or pass `--allow-identical` to run them anyway.

| You pass                                                             | Kind     | What the run loads                                                                                                                                                                                                        |
| -------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A directory, or a git ref of the project, that has a plugin manifest | `plugin` | The directory, the way each harness loads a local plugin. Hooks that the plugin ships load too. A `rules/` folder does not: [name it in the config](../guides/rules-hooks-preconditions.md#name-the-rules) to install it. |
| Any other directory or git ref                                       | `skills` | Each skill in it, copied to the place where the harness discovers a user's skills.                                                                                                                                        |
| `none`                                                               | `none`   | No skills or plugin from your project. Use `run --a none --b ./skills` to see what your skills add.                                                                                                                       |

- **Project.** The project is the git repository that holds the working directory, or the working directory itself when it is not in a repository. The default subject is the project folder, with its uncommitted changes.
- **Directory.** A directory gives the files that git would ship, uncommitted changes included: see [Which files are the subject](#which-files-are-the-subject). A relative path resolves against the working directory. For a folder that is named `none`, write `./none`.
- **Git ref.** Anything that is not a directory must be a git ref of the project. Every file that the commit tracks is exported, and the files of its submodules too. `export-ignore` and `export-subst` change nothing. A submodule that holds skills and was never fetched is a usage error. There is no worktree. The report prints the commit, so a stale local `main` is visible.
- **Plugin manifest.** A directory is a plugin when its root has `.claude-plugin/plugin.json`, `.cursor-plugin/plugin.json`, `.codex-plugin/plugin.json`, `plugin.json`, `.opencode/plugins/`, or a `package.json` with a `pi` key. A plugin loads only in the harnesses it has packaging for. Codex needs `.agents/plugins/marketplace.json`. OpenCode needs a `package.json` with a `main`, or an index file. Cursor loads no plugin. A command that would load a plugin in a harness that cannot take it stops before any run (exit 2). To test the plugin's skills there, name their folder, such as `--subject ./skills`.
- **Skills folder.** The skills are `<dir>/SKILL.md` itself, which is one skill named after the folder; every `<dir>/<name>/SKILL.md` and `<dir>/skills/<name>/SKILL.md`; and every skill in each folder of the working tree that holds a skill with cases, when that folder lies inside `<dir>`. A git ref uses the same folders, relative to the project root. The agent's copy never holds a skill's `evals/` folder. The name of a skill is the name of its folder, and the `name` in its front matter must be the same. A folder with no skill is an error.

## Which files are the subject

One list of files decides what is copied, hashed, checked for links and watched for changes.

- **In a git repository**, a directory gives its tracked files and the untracked files that git does not ignore. So a skill you have not committed yet is tested, and an ignored `.venv` or build folder is not. An untracked `.env`, virtual environment or tool cache stays out even when no `.gitignore` names it. A submodule gives its own files by the same rule.
- **Outside a repository**, a directory gives what is on disk, without `node_modules`, virtual environments (`.venv`, or any folder with a `pyvenv.cfg`), `.tox`, `.nox`, tool caches, and `.env` files. A template such as `.env.example` is kept.
- **A git ref** gives the files of the commit.
- **A folder of skills** then gives only its skills, the files their links lead to, and the `rules` and `instructionFile` of the config. The rest of your project is not part of the test, so an edit of your README never makes a finished run stale. **A plugin** gives all of its files.

Some paths are always left out:

- `.git` and `node_modules`, at any depth.
- The `evals/` folder beside each `SKILL.md`. The agent gets the skill without the checks and expected answers. Any other case directories you select are left out too.
- The output directory, when it is inside the subject.
- The project's config file, `skill-evals.config.json`, when it is inside the subject.
- Every glob in the `subjectExclude` key of the [config file](../reference/config.md). `*` matches within one directory, `**` matches any depth, `?` matches one character, and `{a,b}` matches either. A glob matches a whole path relative to the subject, and a directory that matches goes with everything in it.

### A skill that needs an ignored file

A skill may run a script that a build writes, such as `skills/greet/dist/cli.js`, and git may ignore it. The run does not get that file, and the command says so in one line that names it. To copy it, list it in the config file:

```json
{ "subjectInclude": ["skills/greet/dist/**"] }
```

`subjectInclude` also brings back `node_modules` or a virtual environment that a skill needs. List a path in `subjectExclude` when the skill does not need it, and the line goes away. `subjectExclude` wins when both match. A git ref never holds an ignored file, so a comparison with `main` shows the built file on one side only; compare two directories when both need it. When a link of a skill leads to an ignored file, the command stops and names both.

When git ignores a whole skills folder that holds your cases, such as a personal `.claude/skills/`, that folder is copied as it is on disk, by the rule for a directory outside a repository.

## A run never loads the subject in place

Once per command, each subject is read into memory. Each run gets its own copy, in a `kit-*` directory, and the harness loads that copy. Nothing in the agent's view names the tool or says why the directory exists. The copy is removed when the run ends, on failure and on Ctrl+C too. An empty directory is not copied, because git does not ship one.

A link in the subject that points outside it is a load error, because it would let the agent read a file that is not part of the subject. The tool follows every link on the way, so a chain of links cannot lead out. A link with an absolute target counts as outside. Links that stay inside the subject are kept as links. A socket, a pipe, or a device in the subject is a load error that names it.

Two settings are usage errors, because they would show every case to the agent: a cases directory that is the subject directory or contains it, and an output directory that is the subject directory.

What the agent edits in its copy never reaches the source, or the next run. The tool hashes the copy before and after each run. The run record keeps `subjectMutated`, and `subjectChanges` with the created, modified, and deleted paths. For a skills folder, the agent sees the copies that the harness's adapter places in the run's home, so the tool watches those too and reports their changes as paths inside the subject. The check `subject_unchanged` scores 1 when the agent changed nothing, and 0 with the reason `the subject copy could not be observed` when nothing could be watched:

```json
{ "type": "subject_unchanged" }
```

Every run loads the subject as it was when the command started, so an edit you make meanwhile changes no score. The tool compares the subject's files on disk before the first run and after the last one. When they differ, the command prints a warning with the paths and keeps them in `sourceChanged` of `results.json`. The exit code does not change.

A hook or script in the subject that depends on its absolute path, or on `.git`, sees the copy and not the source. A hook that finds its files relative to the plugin root works. A copy of a large subject takes disk space and time for each run.

Where a `skills` subject goes, inside the run's own home directory:

| Harness       | Location                                                                                                |
| ------------- | ------------------------------------------------------------------------------------------------------- |
| `claude-code` | `~/.claude/skills/<name>/`                                                                              |
| `cursor`      | `~/.cursor/skills/<name>/`                                                                              |
| `codex`       | `~/.agents/skills/<name>/`                                                                              |
| `opencode`    | `~/.agents/skills/<name>/`                                                                              |
| `pi`          | `~/.pi/agent/skills/<name>/`, each named with `--skill` because the run switches Pi's own discovery off |

The files are copied, not linked, from the run's copy of the subject, so every path that is not part of the subject is also missing here. A skill of the same name that you installed globally does not load, because your real home directory is not the run's home.

With `none`, and with every other subject, the harness still loads what it ships with. Some harnesses also fetch plugins that your organization manages. Claude Code did that in the runs behind this document.

## A subject may have options

`<spec>:hooks=off` is the same subject with its hook configuration removed from the copy. The options are `hooks=off`, `rules=on`, `rules=off`, `agents=off`, `agents=except:<glob>`, `agents=only:<glob>`, `skills=only:<glob>` and `skills=except:<glob>`. They change the export that every run copies, never your source, and the subject's revision is the hash of the export after them. [Compare variants of a subject](../guides/compare-variants.md) shows how to run several variants in one command.
