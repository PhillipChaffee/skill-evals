# Readability review of the skill-evals docs

Reviewed December 12, 2026. The 36 entries follow the published sidebar. For each page I looked at who needs it, how soon they can act, what repeats elsewhere, and whether the examples match the documented behavior.

Put _Write a case_, _Read the report_ and _Use it in CI_ together near the top of the sidebar. Follow one skill from its first test through a failing report and the decision to block a merge. Today the first guide a new user sees is _Migrate from 0.0.1_.

On reference pages, give readers a working example they can copy. Define each shared type once and link back to it. For generated pages, edit the source descriptions or the generators under `src/docs/` so the changes survive the next build.

## Getting started

- **Overview.** A reader gets a second Quick start, a catalogue of checks and a configuration table before reaching the links under _Next_. Put those destinations first. Keep the one-sentence purpose and link directly to running a first comparison, writing a case and interpreting a report. [Next steps](https://phillipchaffee.github.io/skill-evals/docs/#next)

- **Quick start.** Keep the greeting exercise. Before the first command, say to start in a folder containing a skill and choose a model available to the installed agent. After the comparison, show one illustrative result row and explain the two counts. End with a link to writing the next case. The five follow-up topics can live on Overview. [First case](https://phillipchaffee.github.io/skill-evals/docs/quick-start/#run-a-first-case)

- **Safety.** Lead with what the reader must review before running someone else’s suite. Put `list --show-prompts` beside a short table showing where the agent, setup scripts, command checks and mock servers run. Keep the macOS read-access limitation and the extent of backend testing visible. Move the Linux mount sequence and canary matching rules below that decision. [Current sandbox boundaries](https://phillipchaffee.github.io/skill-evals/docs/safety/#what-the-sandbox-does-not-cover)

## Guides

- **Migrate from 0.0.1.** The opening sends readers to items 2, 3 and 7 to find changes that affect scores. Group the eight changes under scores, case files and CI. Give each one a symptom and an action. The closing adapter inventory already has a home in _What was verified_. [Upgrade instructions](https://phillipchaffee.github.io/skill-evals/docs/guides/migrate-from-0-0-1/#what-you-must-check)

- **Write a case.** Keep the distinction between testing whether a skill loads and testing its work. Follow one prompt and one check through `validate`, `score`, `show` and `rejudge`. Today a reader passes turn limits, strict keys and editor setup before reaching the authoring exercise. Give the mock pipeline walkthrough its own recipe. Link file-matching details from the check they describe. [Authoring exercise](https://phillipchaffee.github.io/skill-evals/docs/guides/write-a-case/#the-authoring-loop)

- **Organise a suite.** Follow the same `commit-guard` case from its folder through its `smoke` and `routing` tags to a command that lists it. The selection examples switch to other tags and directories, so the reader loses the case they just built. For prompt variants, use the heading _Try different wordings of a prompt_. [Selection examples](https://phillipchaffee.github.io/skill-evals/docs/guides/organise-a-suite/#select-cases)

- **Held-out prompts.** The setup uses `commit-message`, then the results switch to `bro`. Carry one skill through the whole example. Put the development and held-out counts beside the commands that produced them. A drop from 1.00 to 0.67 on three held-out runs gives the reader a reason to try more unseen prompts. [Recall example](https://phillipchaffee.github.io/skill-evals/docs/guides/held-out/#read-the-gap)

- **Multi-turn cases.** Keep the two-message fix-and-push example. Explain beside it which checks see a single turn and which see the final workspace. Put harness support before the reply recipe. Every current adapter marks `askUser` unavailable. Give the instructions for starting from an existing conversation their own guide. [Reply example](https://phillipchaffee.github.io/skill-evals/docs/guides/multi-turn/#ask-the-user-and-reply)

- **Rules, hooks and preconditions.** The main precondition example asks for loaded rule text, which none of the listed adapters reports. Use the existing `SessionStart` hook example to demonstrate an observable precondition. Show what the report says when a harness lacks the capability, when the expected text is missing, and when scoring can proceed. [Precondition example](https://phillipchaffee.github.io/skill-evals/docs/guides/rules-hooks-preconditions/#make-a-run-invalid-instead-of-zero)

- **Check prose with text-metrics.** Keep the release-notes exercise. Add one line of grader output for a banned phrase so the reader can recognize a failure. Keep the bullet-punctuation example near the grader settings. Unicode normalization can sit under a short troubleshooting heading for unexpected counts. [Counting rules](https://phillipchaffee.github.io/skill-evals/docs/guides/prose-checks/#how-it-counts)

- **Judged checks.** Move the experiment from the end of the page to the choice of rubric. It shows how much a judge’s score varied for the same answer. Start with one pass/fail question about the final answer. Introduce the cost of extra votes there. File inputs, API headers and cache keys can follow when readers need them. [Judge variability](https://phillipchaffee.github.io/skill-evals/docs/guides/judged-checks/#how-much-a-judge-moves)

- **Decision checks.** Keep the experimental status prominent. One example assigns a higher score when the decision model says the agent skipped asking before a file deletion. Use a question the final answer can settle, such as “Does the answer use an unexplained abbreviation?” With `expect` set to `no`, a 0.10 probability of “yes” earns 0.90. [Decision examples](https://phillipchaffee.github.io/skill-evals/docs/guides/decision-checks/)

- **Read the report.** Open with one real case row. Identify what changed between A and B, how many valid runs support it, and which check to inspect. The three-run sample says `helped`, while its footnote requires five valid runs per side for a verdict. Use output from one saved comparison. Move JSON fields, JUnit mappings and bootstrap mechanics into linked reference sections. [Verdict example](https://phillipchaffee.github.io/skill-evals/docs/guides/read-the-report/#verdicts-flake-and-discrimination)

- **Compare variants of a subject.** Show the full kit and the same kit with its hook disabled. Explain the first label is the baseline and read one row before extending the command to four subjects. Name this task _Compare a kit with and without a hook_. That distinguishes it from changing a case’s prompt wording. Put label grammar and filter combinations beside the flag definition. [Four-subject example](https://phillipchaffee.github.io/skill-evals/docs/guides/compare-variants/#name-the-variants)

- **Set a pass bar.** Lead with the worked failure at the bottom. Follow it with a small table for choosing a minimum score or a minimum improvement, for one case or the suite. Keep the distinction between a threshold and a statistical verdict. Move the `noise.json` schema out of the procedure. [Worked example](https://phillipchaffee.github.io/skill-evals/docs/guides/pass-bars/#an-example)

  > This suite scored 0.60. With `--min-score 0.7`, the command exits 1 and the CI job fails. Open the case rows to see which checks pulled the score down.

- **Run in parallel, resume and plan.** Start with `plan`, follow with `--jobs` and `--out`, then show how to recover with `--resume`. The closed-laptop example makes recovery concrete. Follow it with the changes that cause a rerun. Put the resume-key details under “Why did this run repeat?” and the lock details under “Why is this directory locked?” [Planning example](https://phillipchaffee.github.io/skill-evals/docs/guides/jobs-resume-plan/#see-what-a-command-would-do)

- **Re-judge stored runs and diff two results.** Open with two questions. Did you change the rubric for a saved run? Use `rejudge`. Do you want to compare two sets of results? Use `diff`. Put `--keep-workspaces` beside the explanation of file-dependent checks, where it affects the next run. Move the archive directory map, file-omission rules and hash construction to a storage reference. [Rescoring conditions](https://phillipchaffee.github.io/skill-evals/docs/guides/rejudge-and-diff/#what-is-not-re-scored)

- **Use it in CI.** Show one complete job for a reviewed suite, including `--yes` on a fresh noninteractive runner, an explicit model and pass threshold, and the artifact to save. Then show what a failed threshold looks like. Move old exit-code behavior to _Migrate_ and rate-limit string matching to troubleshooting. The distinction between retryable failures and low scores belongs here. [Current CI recipe](https://phillipchaffee.github.io/skill-evals/docs/guides/ci/#resume-in-ci)

- **Use it from code.** The first snippet imports three names and uses only `evaluate`. Keep the `evaluate` import and the example’s final line, `process.exitCode = evaluation.exit`. Explain where to find a failed check. Replace the following export catalogue and the discussion of metadata and callback timing with direct links to their API entries. [Programming example](https://phillipchaffee.github.io/skill-evals/docs/guides/from-code/)

## Concepts

- **Subjects.** Keep the opening table of a folder, a Git revision and `none`. Add a concrete line comparing `main` with the current checkout. Explain that each attempt gets a copy and bring the practical consequence for hooks that use `.git` forward. Move the per-harness install locations and duplicate variant-option list to their existing guides. [How the copy works](https://phillipchaffee.github.io/skill-evals/docs/concepts/subjects/#a-run-never-loads-the-subject-in-place)

- **What one run does.** The numbered lifecycle is worth keeping. Reduce it to preparation, the agent run, scoring and cleanup. Move the proxy and certificate variable inventory out of the middle of the launch step. End by explaining that readers can see invalid runs in the report and that only valid runs contribute to the score. [Run lifecycle](https://phillipchaffee.github.io/skill-evals/docs/concepts/one-run/)

- **Capabilities and not-applicable cases.** Keep the matrix and its legend about tested capabilities. Set `sandbox` apart from adapter features. All five cells say `no`, while its definition says availability depends on the machine. Keep the common-set score beside the explanation of how to compare harnesses that ran different cases. [Capability matrix](https://phillipchaffee.github.io/skill-evals/docs/concepts/capabilities/#what-each-harness-declares)

- **The transcript.** Show a short tool call and its result sharing a `callId` before listing the event fields. Retain the capture matrix. Move the byte-decoding example to a technical note and put the history-file distinction beside the example for a case with prior messages. [Event fields](https://phillipchaffee.github.io/skill-evals/docs/concepts/transcript/#the-events)

## Reference

- **Commands and flags.** Give each command a copyable syntax line and links to the flags it accepts. Today the reader scans a 50-row flag table to find the two optional selectors for `show`. Format placeholders as code so the `<glob>` in the `--subjects` agent filter survives rendering. [Command list](https://phillipchaffee.github.io/skill-evals/docs/reference/commands/#commands)

- **Exit codes.** Keep the code table and the example of which code wins when several conditions apply. Condense the invalid-share calculation to one example. A reader looking up `diff` would also benefit from an entry for the `--strict` warning exit. [Command-specific codes](https://phillipchaffee.github.io/skill-evals/docs/reference/exit-codes/#other-commands)

- **Checks.** Give each check a linkable entry and group the 38 types by what they inspect. Lead with the minimum fields and the rule for a passing score. Preserve score-changing exceptions beside the relevant check. For example, a missing file match can pass `file_lacks`, while a missing tool call scores zero on `tool_output_lacks`. [Check catalogue](https://phillipchaffee.github.io/skill-evals/docs/reference/checks/#check-types)

- **Config file.** The two-key example under _JSON Schemas_ is the one to put first. Remove the all-keys example that combines incompatible settings. Rename the _Default of_ column to _CLI flag_ and add the actual default where known. For `judgeTimeout`, the useful lookup answer is 120 seconds. [Two-key configuration](https://phillipchaffee.github.io/skill-evals/docs/reference/config/#json-schemas)

- **API.** Keep the signatures, return types and errors. In the generator, show the four fields `Evaluation` adds and link to `Results` for the 30 inherited fields currently printed twice. Give the type index headings for running an evaluation, reading results and implementing an adapter. [Return type](https://phillipchaffee.github.io/skill-evals/docs/reference/api/#evaluation)

  > `Evaluation` includes every field in `Results` and adds `exit`, `cases`, `applied` and `outDir`.

## Agents

- **Harnesses.** Keep the table that maps each harness to its executable. Add its isolation support there. Three harness sections repeat the same `--isolated` limitation, and the Claude Code section repeats its managed-policy caveat. State that limit once and link to it from the table. [Harness comparison](https://phillipchaffee.github.io/skill-evals/docs/agents/harnesses/)

- **How each harness is started.** Keep this short page. The launch table answers how each adapter starts a run, passes the prompt and reports metrics. Put it ahead of the four install-size figures offered to explain the preference for Pi. Retain the executable override for readers diagnosing a version-manager shim. [Launch table](https://phillipchaffee.github.io/skill-evals/docs/agents/how-they-run/)

- **What was verified.** Open with a summary of the latest tested version, verification method and remaining uncertainty for each harness. The December Claude Code login result currently precedes a November table that still lists subscription login as unconfirmed. Keep both observations under dated headings so readers can tell which one applies to their version. [Dated evidence](https://phillipchaffee.github.io/skill-evals/docs/agents/verified/)

- **Verify the other harnesses on your machine.** Rename this _Contribute a harness capture_. It guides a contributor through collecting sanitized evidence, while the current title also attracts users checking their own installation. Make one harness the unit of work and prefill the _Observed_ column for the 13 of 24 capabilities the exercise says it cannot test. Keep the final privacy review before submission. [Contributor worksheet](https://phillipchaffee.github.io/skill-evals/docs/agents/verify-on-your-machine/)

- **Add a harness.** Let the main procedure end when a contributor has registered the adapter and verified a real stream fixture. Turn step 7’s long paragraph into a table pairing each optional capability with the implementation and evidence it needs. Move the 250 ms pipe-drain detail out of the prompt-passing instructions. [Adapter procedure](https://phillipchaffee.github.io/skill-evals/docs/agents/add-a-harness/)

## Project

- **Developing.** Lead with the install command, the command that runs all gates, and the build. Use the individual gate commands for diagnosing failures. The generated-page inventory is useful to editors. Bring it into line with the build by including _Exit codes_, _Capabilities_ and _The transcript_. [Development instructions](https://phillipchaffee.github.io/skill-evals/docs/project/developing/)

- **Releasing.** Keep the three-step release procedure. Give tag failures their own heading and replace the phrase about running every gate above with a link to the Publish workflow. Put the tag ruleset and environment approval under a repository-setup heading so a maintainer can distinguish them from steps performed on each release. [Release procedure](https://phillipchaffee.github.io/skill-evals/docs/project/releasing/)

- **Changelog.** The 0.1.0 section has 64 entries. It both adds and removes Claude Code’s `askUser` capability under the same heading. Lead with the behavior a user gets, the upgrade action and the change in default run cost. Keep the underlying observations in dated verification notes. Edit the root `CHANGELOG.md`, which also supplies the website. [Release notes](https://phillipchaffee.github.io/skill-evals/docs/project/changelog/)
