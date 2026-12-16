# Skill-local cases: design

PR #8 lets each skill keep its cases in `evals/` beside its `SKILL.md`. Its review found seven issues. This spec records the author's decision on each, plus one more: delete project-level case folders. The tool has no users yet, so no change keeps compatibility or migrates anything.

## Decisions

| #   | Issue                                                                                                                  | Decision                                                                                                                                 |
| --- | ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | A skill at the repository root (`SKILL.md` at the top) mishandles held-out cases                                       | Out of scope. Skills always live in folders. A root `SKILL.md` is no longer a source of cases.                                           |
| 2   | Side A of a comparison ships an old `evals/cases`                                                                      | Out of scope: no users, no migration.                                                                                                    |
| 3   | A linked `skills/` folder no longer loads, and harness folders (`.claude/skills`, `.cursor/skills`) are never searched | Replace discovery with a recursive search for folders named `skills` (below).                                                            |
| 4   | Case IDs change for reasons unrelated to the case                                                                      | A case ID is always `<skill>/<case>`, however its folder was chosen.                                                                     |
| 5   | The MCP guide's `^failed$` check rejects real answers such as `Failed.`                                                | The guide's checks become `\bfailed\b` and `\bsuccess\b` with flag `i`. The docs test's scripted agent answers `Failed.` and `Success.`. |
| 6   | `examples/skills/pipeline-status` never makes the agent use its skill                                                  | The example becomes the guide's finished version, plus a `skill_loaded` check on each case.                                              |
| 7   | Held-out folders get no skill prefix                                                                                   | Delete held-out cases entirely.                                                                                                          |
| 8   | Project-level case folders (`<root>/evals/cases`, any `--cases` folder that is not a skill's)                          | Delete. Cases live only in `<skill>/evals/`.                                                                                             |

## Behavior after the change

**Where cases live.** Only in `<skill>/evals/<case>/`, where `<skill>` is a folder that holds `SKILL.md`. The ID of `skills/greet/evals/morning/` is `greet/morning`. The prefix is the skill's folder name, never a frontmatter name, a checkout name or a cases folder's basename.

**The search.** Without `--cases` or a config `cases`, the CLI searches the project. The project is the git top folder, or the current folder outside git. The search covers the project folder itself and every folder named `skills` below it. A child folder of one of those that holds `SKILL.md` is a skill, and its `evals/` folder, when it is a real directory, holds its cases. The search:

- follows no link, and skips `.git`, `node_modules` and folders it cannot read;
- stops at any folder that holds `.git`, so nested checkouts (Claude Code's `.claude/worktrees/*`, submodules) are not searched;
- never enters a skill, so fixture skills inside a case's `workspace/` are not found.

The search therefore covers `skills/`, `.claude/skills/`, `.cursor/skills/`, `.agents/skills/`, `.opencode/skills/`, `plugins/<name>/skills/` and `packages/<name>/.claude/skills/`, from any folder of a git project.

**Explicit folders.** `--cases` and the config key `cases` replace the search. Each entry must be a folder named `evals` whose parent holds `SKILL.md`. The `evals` folder itself need not exist yet. Any other folder is a usage error. Several skills can be passed together.

**Clashes.** Two skills with the same folder name that both supply cases are a usage error that names both folders and says how to choose one. A skill folder name that cannot start a case ID (it holds `@` or `,`) is a usage error that names the folder.

**The agent's skills.** A subject (the working tree, a git ref, a folder) loads:

- its own `SKILL.md`, as one skill named after its folder;
- every `<name>/SKILL.md` and `skills/<name>/SKILL.md`;
- every skill in each working-tree folder that holds a skill with cases this command uses, when that folder lies inside the subject. A git ref uses the same relative folders.

The agent's copy never holds a skill's `evals/` folder.

**init.** `init <skill>/<case>` searches every skills folder, with or without cases, and writes to that skill's `evals/`. With one skill in the project, `init <case>` writes below it. Two skills with the same name: the one with `evals/` wins; with neither or both, init stops and names both.

**Held-out.** Gone: `--heldout`, `--heldout-cases`, config `heldoutCases`, the variant key `heldout`, the held-out column and gap of the trigger table, the `dev` and `held-out` columns of the coverage table, and the held-out guide. The trigger table keeps recall and the false-trigger rate per target skill.

## Out of scope

- Standalone skill repositories and migration (decisions 1 and 2).
- The command checks' "held-out files" (`grader/`, copied in after the agent exits). That is a different feature and keeps its name.
- The ID format of the public `loadCases(dir)`, which stays relative to `dir`.
- Skills whose folder starts with `_`.

## Changes from the review discussion

- The agent's skills no longer include `.<name>/skills` at the subject's top. A prototype measured that no layout needs it, because a folder with cases is loaded anyway.
- `check` must not stop on a case clash after it has run the harnesses. It reports the clash in its host line instead.
