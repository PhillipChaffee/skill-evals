# Contributing

Bug reports and pull requests are welcome. For a larger change, open an issue first, so that nobody writes code that does not fit. Report a security problem as [SECURITY.md](SECURITY.md) says.

A report from a real machine helps most with Codex, OpenCode, Pi and macOS, which have had few real runs. [Verify on your machine](docs/src/content/docs/agents/verify-on-your-machine.md) has the steps.

## Set up

You need npm and Node.js 22.22.2 or later, or 24.15 or later. The package itself runs on any 22; the lint tools ask for more.

```sh
git clone https://github.com/PhillipChaffee/skill-evals.git
cd skill-evals
npm ci
npm run build
node dist/bin.js --help
```

To try your build on your own skills, run `node <path to the checkout>/dist/bin.js` in that project in place of `npx skill-evals`.

## Before you open a pull request

```sh
npm run format:check
npm run typecheck
npm run lint
npm test
npm run knip
npm run lint:graph
```

`npm test` fails under 95% coverage. While you work, run one file without the coverage gate:

```sh
npx vitest run src/__tests__/stats.test.ts --coverage.enabled=false
```

No test calls a model. The tests start stand-in agents, mostly the one in `test/fixtures/fake-harness.mjs`, and real child processes. CI also checks spelling, Markdown, links and copied code. [Developing](docs/src/content/docs/project/developing.md) explains each gate and how the website is built.

If a user will notice the change, add a line under "Unreleased" in [CHANGELOG.md](CHANGELOG.md).

## Map of the source

A command goes through these files, in this order.

| Step                             | Where                                                                                                   |
| -------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Read the command line and config | `src/bin.ts`, `src/cli.ts`, `src/flags/`, `src/project.ts`                                              |
| The commands                     | `src/commands/`; `check` is `src/probe.ts`                                                              |
| Find and load the cases          | `src/select.ts`, `src/skill-cases.ts`, `src/cases/`, `src/turns/`, `src/history/`                       |
| Find the versions to compare     | `src/subject/`                                                                                          |
| Check everything before any run  | `src/prepare.ts`, `src/approval.ts`, `src/applicability.ts`, `src/blinding/`                            |
| Run the plan                     | `src/evaluate.ts`, `src/run/run-loop.ts`, `src/schedule.ts`                                             |
| Make one run                     | `src/run/run.ts`: a workspace, a home and a copy of the skill, then the harness in `src/session/`       |
| Talk to a coding agent           | `src/harnesses/<id>/`, which turns its output into the one transcript form of `src/harnesses/shared.ts` |
| Confine it                       | `src/os-sandbox.ts`, `src/sandbox-masks.ts`                                                             |
| Score the run                    | `src/checks/`, `src/judge/`, `src/decision.ts`, `src/score/`                                            |
| Compare the versions             | `src/stats.ts`, `src/comparison.ts`, `src/noise.ts`                                                     |
| Save and report                  | `src/store.ts`, `src/finish.ts`, `src/report/`                                                          |
| Score saved runs again, compare  | `src/rejudge/`, `src/rescore.ts`, `src/diff/`                                                           |

`src/mcp/` is the mock MCP server. `src/index.ts` is what the package exports. `src/docs/` writes the reference pages and the schemas. `src/testing/` has helpers for the tests. Neither of the last two ships.

Most tests are in `src/__tests__/`, and some are in a `__tests__` folder beside the code they cover. A new test goes in its own file, never in the file that it tests.

## Add a check type

1. Add the type to the record of its family in `src/checks/`, such as `OUTPUT_CHECKS` in `src/checks/output.ts`. `scores` is the sentence that the docs show. `needs` names what the harness must be able to report.
2. A field that no other check has goes in a file such as `src/checks/file-fields.ts`, with its meaning and its parser. Most checks need none.
3. Test when it scores 1, when it scores 0, and that it scores nothing when the harness cannot see what it asks about.
4. Add an example case in `examples/skills/demo/evals/<type>/`. A test fails without one.
5. Run `npm run docs:reference`. It writes the reference pages and the JSON schemas again. Commit what changed.

## Add a harness

[Add a harness](docs/src/content/docs/agents/add-a-harness.md) has the steps. An adapter needs a captured stream from the real agent, with everything private removed by `scripts/capture-streams.sh`. Do not write one from documentation alone.

## License

Contributions are under the [MIT license](LICENSE).
