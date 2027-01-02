---
title: Subjects
description: What a run loads, which is a plugin, a folder of skills, or nothing.
---

A subject is the version you test. `score --subject ./skills` tests the skills in one folder.

By default, `run` compares your local `main` branch (A) with your working tree (B). Use `--a` and `--b` to choose other versions.

| You pass                                                             | Kind     | What the run loads                                                                                                                                                                                                        |
| -------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A directory, or a git ref of the project, that has a plugin manifest | `plugin` | The directory, the way each harness loads a local plugin. Hooks that the plugin ships load too. A `rules/` folder does not: [name it in the config](../guides/rules-hooks-preconditions.md#name-the-rules) to install it. |
| Any other directory or git ref                                       | `skills` | Each skill in it, copied to the place where the harness discovers a user's skills.                                                                                                                                        |
| `none`                                                               | `none`   | No skills or plugin from your project. Use `run --a none --b ./skills` to see what your skills add.                                                                                                                       |

- **Project.** The project is the git repository that holds the working directory, or the working directory itself when it is not in a repository. The default subject is the project folder, with its uncommitted changes.
- **Directory.** A directory is copied as it is on disk, uncommitted changes included. A relative path resolves against the working directory. For a folder that is named `none`, write `./none`.
- **Git ref.** Anything that is not a directory must be a git ref of the project. It is exported with `git archive` and `tar`, so a path that `.gitattributes` marks `export-ignore` is left out. There is no worktree. The report prints the commit, so a stale local `main` is visible. A missing `tar` is a usage error.
- **Plugin manifest.** A directory is a plugin when its root has `.claude-plugin/plugin.json`, `.cursor-plugin/plugin.json`, `.codex-plugin/plugin.json`, `plugin.json`, `.opencode/plugins/`, or a `package.json` with a `pi` key. A plugin loads only in the harnesses it has packaging for. Codex needs `.agents/plugins/marketplace.json`. OpenCode needs a `package.json` with a `main`, or an index file. Cursor loads no plugin. A command that would load a plugin in a harness that cannot take it stops before any run (exit 2). To test the plugin's skills there, name their folder, such as `--subject ./skills`.
- **Skills folder.** The skills are `<dir>/SKILL.md` itself, which is one skill named after the folder; every `<dir>/<name>/SKILL.md` and `<dir>/skills/<name>/SKILL.md`; and every skill in each folder of the working tree that holds a skill with cases, when that folder lies inside `<dir>`. A git ref uses the same folders, relative to the project root. The agent's copy never holds a skill's `evals/` folder. The name of a skill is the name of its folder, and the `name` in its front matter must be the same. A folder with no skill is an error.

## A run never loads the subject in place

Once per command, each subject is exported to a temp directory. Each run then gets its own copy of that export, in a `kit-*` directory, and the harness loads the copy. Nothing in the agent's view names the tool or says why the directory exists. The export and the copies are removed when they are no longer needed, on failure and on Ctrl+C too.

The export always leaves out:

- `.git` and `node_modules`, at any depth.
- The `evals/` folder beside each `SKILL.md`. The agent gets the skill without the checks and expected answers. The export also omits any other case directories you select.
- The output directory, when it is inside the subject.
- The project's config file, `skill-evals.config.json`, when it is inside the subject.
- Every glob in the `subjectExclude` key of the [config file](../reference/config.md). `*` matches within one directory, `**` matches any depth, `?` matches one character, and `{a,b}` matches either. A glob matches a whole path relative to the subject, and a directory that matches goes with everything in it.

A directory that is empty only because of these exclusions is left out as well, so the agent does not see the path of an excluded directory. A directory that was already empty in the source stays.

A link in the subject that points outside it is a load error, because a link would let the agent read a file the export left out. The tool follows every link on the way, so a chain of links cannot lead out. A link with an absolute target counts as outside. Links that stay inside the subject are kept as links. A socket, a pipe, or a device in the subject is a load error that names it.

Two settings are usage errors, because they would show every case to the agent: a cases directory that is the subject directory or contains it, and an output directory that is the subject directory.

What the agent edits in its copy never reaches the source, or the next run. The tool hashes the copy before and after each run. The run record keeps `subjectMutated`, and `subjectChanges` with the created, modified, and deleted paths. For a skills folder, the agent sees the copies that the harness's adapter places in the run's home, so the tool watches those too and reports their changes as paths inside the subject. The check `subject_unchanged` scores 1 when the agent changed nothing, and 0 with the reason `the subject copy could not be observed` when nothing could be watched:

```json
{ "type": "subject_unchanged" }
```

The export itself is hashed too, before each run copies it. A run that edited it fails the command, because every later run would load the edit. The tool also hashes the source directory, with the same exclusions, before the first run and after the last one. When it differs, the command prints `the subject directory changed during the run` with the paths, and exits 3. A git ref has no source directory to hash, because a commit cannot change.

A hook or script in the subject that depends on its absolute path, or on `.git`, sees the copy and not the source. A hook that finds its files relative to the plugin root works. A copy of a large subject takes disk space and time for each run.

Where a `skills` subject goes, inside the run's own home directory:

| Harness       | Location                                                                                                |
| ------------- | ------------------------------------------------------------------------------------------------------- |
| `claude-code` | `~/.claude/skills/<name>/`                                                                              |
| `cursor`      | `~/.cursor/skills/<name>/`                                                                              |
| `codex`       | `~/.agents/skills/<name>/`                                                                              |
| `opencode`    | `~/.agents/skills/<name>/`                                                                              |
| `pi`          | `~/.pi/agent/skills/<name>/`, each named with `--skill` because the run switches Pi's own discovery off |

The files are copied, not linked, from the run's copy of the subject, so every path that the export leaves out is also missing here. A skill of the same name that you installed globally does not load, because your real home directory is not the run's home.

With `none`, and with every other subject, the harness still loads what it ships with. Some harnesses also fetch plugins that your organization manages. Claude Code did that in the runs behind this document.

## A subject may have options

`<spec>:hooks=off` is the same subject with its hook configuration removed from the copy. The options are `hooks=off`, `rules=on`, `rules=off`, `agents=off`, `agents=except:<glob>`, `skills=only:<glob>` and `skills=except:<glob>`. They change the export that every run copies, never your source, and the subject's revision is the hash of the export after them. [Compare variants of a subject](../guides/compare-variants.md) shows how to run several variants in one command.
