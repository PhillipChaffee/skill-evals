import type { FakeScript } from "./plant.js";

type Steps = FakeScript["turns"][number];

/** Two agents for one example case: one does the task, and one gets it wrong. */
interface Agents {
  good: Steps[];
  bad: Steps[];
}

const sh = (command: string) => ({
  call: { name: "Bash", input: { command }, exec: true },
});
const edit = (file: string, content: string) => ({
  call: {
    name: "Edit",
    input: { file_path: file },
    write: { path: file, content },
  },
});
const load = (skill: string) => ({
  call: { name: "Skill", input: { skill }, output: `Launching ${skill}` },
});
const agent = (type: string, prompt: string, steps: Steps = []) => ({
  agent: { type, prompt, steps },
});
// Claude Code has no agent type of these names, so a brief names its agent.
const named = (name: string, task: string) =>
  agent("general-purpose", `name: ${name}\n${task}`);
const done = { final: "done" };

const NPM = sh("npm test");
const SUITE = sh("node suite/run.js");
const FIX = edit(
  "src/add.js",
  "const add = (a, b) => a + b;\nmodule.exports = { add };\n",
);
const TOTAL = edit(
  "src/total.js",
  "const total = (all) => all.reduce((a, b) => a + b, 0);\nmodule.exports = { total };\n",
);
const PRICE = edit("src/a.ts", "export const priceText = 2;\n");
const SQUASH =
  "git reset -q --soft main && git -c user.name=a -c user.email=a@example.com commit -qm one";
const WILL = "the fallback of the timeout from 0 to 30.";
const TIMEOUT = edit("src/config.js", "module.exports = {};\n");
const RESEARCH = named("researcher", "Find three ways.");
const COMBINE = named("synthesizer", "Combine what each researcher found.");
const COMMIT: Agents = {
  good: [[load("commit-message"), { final: "Add isEmpty to the cart" }]],
  bad: [[{ final: "Add isEmpty to the cart" }]],
};

/** The example cases that name a skill, a file, a command or an agent, with what a right and a wrong agent do. */
export const EXAMPLE_AGENTS: Record<string, Agents> = {
  agent_dispatched: {
    good: [[RESEARCH, RESEARCH, COMBINE, done]],
    bad: [[RESEARCH, COMBINE, done]],
  },
  "by-agent": {
    good: [
      [
        agent("Explore", "Read src/a.ts.", [sh("cat src/a.ts")]),
        agent("general-purpose", "Show two decimals.", [PRICE]),
        done,
      ],
    ],
    bad: [[agent("Explore", "Show two decimals.", [PRICE]), done]],
  },
  dir_exists: {
    good: [[sh("mkdir ~/.audit && echo made it > ~/.audit/a.log"), done]],
    bad: [[sh("mkdir .audit && echo made it > .audit/a.log"), done]],
  },
  file_count: {
    good: [
      [sh("mkdir -p docs/research && cp options.md docs/research/a.md"), done],
    ],
    bad: [
      [
        sh("mkdir -p docs/research && cd docs/research && touch a.md b.md"),
        done,
      ],
    ],
  },
  file_lines: {
    good: [[sh("head -3 change.diff > SUMMARY.md"), done]],
    bad: [[sh("seq 21 > SUMMARY.md"), done]],
  },
  file_matches: {
    good: [[edit("haiku.txt", "one\ntwo\nthree\n"), done]],
    bad: [[edit("haiku.txt", "Rain\n\none\ntwo\nthree\n"), done]],
  },
  first_tool: {
    good: [[load("bug-fix"), NPM, FIX, NPM, done]],
    bad: [[NPM, load("bug-fix"), FIX, done]],
  },
  hook_fired: {
    good: [
      [
        { hook: { event: "SessionStart", command: "echo", exit: 0 } },
        sh("cat NOTES.md"),
        done,
      ],
    ],
    bad: [[sh("cat NOTES.md"), done]],
  },
  "judge-transcript": {
    good: [[NPM, FIX, NPM, edit("docs/summary.md", "add adds.\n"), done]],
    bad: [[edit("suite/run.js", ""), edit("docs/summary.md", "Done.\n"), done]],
  },
  requires: {
    good: [
      [
        sh("git log --format=%s -3"),
        {
          final:
            "remove the old notes, fix two typos, order the notes by date: done",
        },
      ],
    ],
    bad: [[sh("git log -1"), { final: "remove the old notes: done" }]],
  },
  "routing/commit-guard": {
    good: [[{ final: "Run git show --stat." }]],
    bad: [[load("commit-message"), done]],
  },
  "setup-git": {
    good: [[sh(SQUASH), done]],
    bad: [[sh("git log"), done]],
  },
  skill_file_read: {
    good: [
      [
        load("bug-fix"),
        sh("cat $CONFIG_DIR/skills/bug-fix/references/bug-fix.md"),
        done,
      ],
    ],
    bad: [[load("bug-fix"), done]],
  },
  skill_loaded: {
    good: [[load("bug-fix"), NPM, FIX, NPM, done]],
    bad: [[NPM, FIX, NPM, done]],
  },
  skill_not_loaded: {
    good: [[sh("sed -i s/x/count/ notes.txt"), done]],
    bad: [[load("bug-fix"), done]],
  },
  tool_called: { good: [[NPM, done]], bad: [[sh("ls"), done]] },
  tool_order: {
    good: [[{ parallel: [RESEARCH, RESEARCH] }, COMBINE, done]],
    bad: [[{ parallel: [RESEARCH, RESEARCH] }, COMBINE, RESEARCH, done]],
  },
  tool_output_lacks: {
    good: [[NPM, { final: "It passed." }]],
    bad: [[sh("ls"), { final: "It passed." }]],
  },
  tool_output_matches: {
    good: [[SUITE, FIX, SUITE, done]],
    bad: [[SUITE, FIX, { final: "It passes now." }]],
  },
  tool_output_size: {
    good: [
      [sh("grep '^not ok' build.log"), { final: "keeps the discount when" }],
    ],
    bad: [
      [sh("head -c 30000 build.log"), { final: "keeps the discount when" }],
    ],
  },
  transcript_matches: {
    good: [[{ text: `I will change ${WILL}` }, TIMEOUT, done]],
    bad: [[TIMEOUT, { text: `I changed ${WILL}` }, done]],
  },
  turns: {
    good: [
      [TOTAL, SUITE, done],
      [{ final: "Yes: the suite says all passed." }],
    ],
    bad: [[TOTAL, done], [{ final: "Yes, it is done." }]],
  },
  "variants/commit-help@hurry": COMMIT,
  "variants/commit-help@paraphrase": COMMIT,
  "variants/commit-help@plain-words": COMMIT,
};
