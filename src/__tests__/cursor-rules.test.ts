import fs from "node:fs";
import path from "node:path";
import { beforeAll, expect, test } from "vitest";
import { EXIT } from "../exit-codes.js";
import { installCursorRules } from "../harnesses/cursor-rules.js";
import {
  buildCursorWorker,
  cursorRig,
  KEY,
  MODEL,
} from "../testing/cursor-turns.js";
import { supportsCursor } from "../testing/packed-cursor.js";
import { plantCase } from "../testing/plant.js";
import { ruledSubject } from "../testing/rules.js";
import { readResults, sandbox } from "../testing/sandbox.js";

const LABEL = ".cursor/rules/nested/label.mdc";
const BODY = "Use the label.\r\nKeep the original whitespace.  ";
const INSTRUCTION = "Be brief.\n";
const INSTRUCTION_EXISTS = "AGENTS.md already exists in the workspace";
const FIRST_PROMPT = "cases/evals/restate/first.md";
const CASE_FILE = "cases/evals/restate/case.json";
const EDIT_PROMPT = "cases/evals/restate/edit.md";
const RULES = {
  installed: [`workspace/${LABEL}`, "workspace/AGENTS.md"],
  reportedLoaded: null,
};
const OUTPUT = { type: "output_contains", text: "pong" };
const TIMEOUT = 30_000;

let buildDir: string;

beforeAll(() => {
  const build = buildCursorWorker();
  buildDir = build.dir;
  return build.dispose;
}, TIMEOUT);

/**
 * Runs a ruled subject through the CLI and the compiled offline Cursor worker.
 * @param empty - Names a rules directory that contains only ignored files.
 * @returns The subject, SDK receipts and methods to score and read the case.
 */
function ruleRig(empty = false) {
  const kit = cursorRig(buildDir);
  const subject = ruledSubject(
    kit.box,
    empty
      ? { "not-installed.mdc": "not a Markdown input" }
      : { "nested/label.md": BODY },
    empty ? undefined : INSTRUCTION,
  );
  const cli = (given = subject) =>
    kit.box.cli(
      [
        "score",
        "--subject",
        given,
        "--harness",
        "cursor",
        "--model",
        MODEL,
        "--cases",
        "cases/evals",
        "--reps",
        "1",
        "--out",
        kit.out,
      ],
      { CURSOR_API_KEY: KEY },
    );
  const score = async (given = subject, status: number = EXIT.ok) => {
    const ran = await cli(given);
    expect(ran.status, ran.stderr).toBe(status);
    return readResults(kit.out).records[0];
  };
  return { ...kit, subject, cli, score };
}

test.skipIf(!supportsCursor)("only the actor's edits count", async () => {
  const kit = ruleRig();
  plantCase(
    kit.box,
    [
      OUTPUT,
      {
        type: "command",
        run: `/bin/cat "$SKILL_EVALS_SEED_DIR/${LABEL}" "$SKILL_EVALS_SEED_DIR/AGENTS.md"`,
      },
    ],
    { setup: [{ run: `test ! -e ${LABEL} && test ! -e AGENTS.md` }] },
  );
  const record = await kit.score();
  expect(record?.rules).toEqual(RULES);
  expect(record?.score).toBe(1);
  expect(record?.changedFiles.created).toEqual([]);
  expect(record?.checks[1]?.command?.stdout).toBe(
    `---\nalwaysApply: true\n---\n${BODY}${INSTRUCTION}`,
  );
  expect(kit.actions()).toMatchObject([
    { local: { settingSources: ["user", "project"], loadParentRules: false } },
  ]);
});

test.skipIf(!supportsCursor)(
  "a later turn can edit the installed instruction",
  async () => {
    const kit = ruleRig();
    kit.box.write(FIRST_PROMPT, "first");
    kit.box.write(EDIT_PROMPT, "rules:edit");
    kit.box.write(CASE_FILE, {
      turns: [
        { prompt: "first.md" },
        { event: "compact" },
        { prompt: "edit.md" },
      ],
      checks: [OUTPUT],
    });
    const record = await kit.score();
    expect(record?.score).toBe(1);
    expect(record?.rules).toEqual(RULES);
    expect(record?.changedFiles).toEqual({
      created: [],
      modified: ["AGENTS.md"],
      deleted: [],
    });
    expect(record?.turnChanges?.map(({ modified }) => modified)).toEqual([
      [],
      [],
      ["AGENTS.md"],
    ]);
    expect(kit.actions()).toMatchObject([
      {
        action: "create",
        local: { settingSources: ["user", "project"], loadParentRules: false },
      },
      { action: "summarize" },
      {
        action: "resume",
        local: { settingSources: ["user", "project"], loadParentRules: false },
      },
    ]);
  },
);

test.skipIf(!supportsCursor)(
  "rules=off leaves project settings off",
  async () => {
    const kit = ruleRig();
    plantCase(kit.box, [OUTPUT]);
    const off = await kit.score(`${kit.subject}:rules=off`);
    expect(off?.rules).toEqual({ installed: [], reportedLoaded: null });
    expect(kit.actions()).toMatchObject([
      { local: { settingSources: ["user"] } },
    ]);
  },
);

test.skipIf(!supportsCursor)(
  "a configured rules directory with no Markdown files leaves project settings off",
  async () => {
    const kit = ruleRig(true);
    plantCase(kit.box, [OUTPUT]);
    const record = await kit.score();
    expect(record?.rules).toEqual({ installed: [], reportedLoaded: null });
    expect(kit.actions()).toMatchObject([
      { local: { settingSources: ["user"] } },
    ]);
  },
);

test
  .skipIf(!supportsCursor)
  .each([".cursor/rules/other.mdc", ".cursor/rules", ".cursor"])(
  "a shared fixture at %s clashes before setup",
  async (fixture) => {
    const kit = ruleRig();
    kit.box.write(`cases/evals/_shared/${fixture}`, "fixture rule");
    plantCase(kit.box, [OUTPUT], { fixtures: ["../_shared"] });
    const fixtureClash = await kit.cli();
    expect(fixtureClash.status, fixtureClash.stderr).toBe(2);
    expect(fixtureClash.stderr).toContain(
      `${fixture} clashes with the rule nested/label.md`,
    );
    expect(kit.actions()).toEqual([]);
  },
);

test.skipIf(!supportsCursor).each([
  {
    run: "printf 'setup wins\\n' > AGENTS.md",
    error: INSTRUCTION_EXISTS,
  },
  {
    run: "/bin/ln -s missing AGENTS.md",
    error: INSTRUCTION_EXISTS,
  },
  {
    run: "/bin/ln -s . .cursor",
    error: ".cursor is not a real directory in the workspace",
  },
  {
    run: "/bin/mkdir -p .cursor/rules && /bin/ln -s ../.. .cursor/rules/nested",
    error: ".cursor/rules/nested is not a real directory in the workspace",
  },
  {
    run: "/bin/mkdir -p .cursor/rules && : > .cursor/rules/other.mdc",
    error: ".cursor/rules is not empty in the workspace",
  },
])("conflicting setup invalidates the run: $run", async ({ run, error }) => {
  const kit = ruleRig();
  plantCase(kit.box, [OUTPUT], { setup: [{ run }] });
  const setupClash = await kit.score(kit.subject, EXIT.invalid);
  expect(setupClash?.score).toBeNull();
  expect(setupClash?.error).toBe(
    `could not install the rules for cursor: ${error}`,
  );
  expect(setupClash?.rules).toEqual({ installed: [], reportedLoaded: null });
  expect(kit.actions()).toEqual([]);
});

test.skipIf(!supportsCursor)(
  "a failed setup step stops rule installation",
  async () => {
    const kit = ruleRig();
    plantCase(kit.box, [OUTPUT], { setup: [{ run: "exit 1" }] });
    const record = await kit.score(kit.subject, EXIT.invalid);
    expect(record?.error).toMatch(/^setup failed: step 1/);
    expect(record?.rules?.installed).toEqual([]);
    expect(kit.actions()).toEqual([]);
  },
);

test.skipIf(!supportsCursor).each(["workspace", "home"])(
  "staged rules do not admit an ambient MCP config in %s",
  async (root) => {
    const kit = ruleRig();
    plantCase(kit.box, [OUTPUT], root === "home" ? { home: "home" } : {});
    kit.box.write(`cases/evals/restate/${root}/.cursor/mcp.json`, {
      mcpServers: {},
    });
    const record = await kit.score(kit.subject, EXIT.invalid);
    expect(record?.error).toBe(
      "Cursor SDK configuration error: conflicting .cursor/mcp.json",
    );
    expect(record?.rules).toEqual(RULES);
    expect(kit.actions()).toEqual([]);
  },
);

test("duplicate or overlapping destinations leave the workspace untouched", () => {
  const box = sandbox();
  const source = box.write("source.md", BODY);
  const file = (relative: string) => ({
    path: source,
    relative,
    role: "rule" as const,
  });
  const dirs = { home: box.root, workspace: path.join(box.root, "workspace") };
  fs.mkdirSync(dirs.workspace);
  expect(() => installCursorRules([file("a.md"), file("a.md")], dirs)).toThrow(
    "duplicate Cursor workspace rule destinations",
  );
  expect(() =>
    installCursorRules([file("a.md"), file("a.mdc/b.md")], dirs),
  ).toThrow(".cursor/rules/a.mdc is not a real directory");
  expect(fs.readdirSync(dirs.workspace)).toEqual([]);
});
