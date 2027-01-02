import fs from "node:fs";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { idProblem, nameProblem } from "../../cases/case-id.js";
import { loadCases } from "../../cases/cases.js";
import { TEMPLATES } from "../../init-templates.js";
import { sandbox } from "../../testing/sandbox.js";
import type { Sandbox } from "../../testing/sandbox.js";

const USAGE_ERROR = 2;
const KINDS = Object.keys(TEMPLATES);

const EVALS = "skills/commit/evals";

/**
 * Starts a project with one skill and no cases yet.
 * @returns A project whose only skill is skills/commit.
 */
function withSkill(): Sandbox {
  const box = sandbox();
  box.write("skills/commit/SKILL.md", "Write a commit message.");
  return box;
}

test("every init template loads, and validate reports only its placeholders", async () => {
  const box = sandbox();
  box.write("cases/SKILL.md", "Restate a message.");
  const cases = path.join(box.root, "cases", "evals");
  for (const kind of KINDS) {
    const made = await box.cli([
      "init",
      kind,
      "--kind",
      kind,
      "--cases",
      cases,
    ]);
    expect(made.status, `${kind}: ${made.stderr}`).toBe(0);
    expect(made.stdout).toContain(path.join(cases, kind, "case.json"));
  }
  const checked = await box.cli([
    "validate",
    "--cases",
    cases,
    "--subject",
    "none",
  ]);
  // The prompt of each, and a name in the checks of three of them.
  expect(checked.status, checked.stdout).toBe(USAGE_ERROR);
  expect(checked.stdout).toContain(
    `${String(KINDS.length)} cases, ${String(KINDS.length + 3)} problems`,
  );
  for (const line of checked.stdout.match(/^problem .*$/gm) ?? []) {
    expect(line).toContain(" that init wrote");
  }
  expect(
    loadCases(cases)
      .map(({ kind }) => kind)
      .sort(),
  ).toEqual(KINDS.sort());
});

test("every template names the skill of the id, so validate has nothing to warn about", async () => {
  const box = withSkill();
  box.write("skills/review/SKILL.md", "Review a change.");
  for (const kind of KINDS) {
    const made = await box.cli(["init", `commit/${kind}`, "--kind", kind]);
    expect(made.status, made.stderr).toBe(0);
    const text = fs.readFileSync(
      path.join(box.root, EVALS, kind, "case.json"),
      "utf8",
    );
    expect(JSON.parse(text)).toMatchObject({ targets: ["commit"] });
  }
  const checked = await box.cli(["validate"]);
  expect(checked.stdout).not.toContain("is not a skill of the subject");
});

test.each([
  ["nosuch/morning", 'no skill is named "nosuch"; found commit, review'],
  ["commi/morning", 'no skill is named "commi"; did you mean commit/morning?'],
  ["morning", "such as commit/morning; found commit, review"],
])("init %s names the skills there are", async (id, said) => {
  const box = withSkill();
  box.write("skills/review/SKILL.md", "Review a change.");
  const made = await box.cli(["init", id, "--kind", "trigger"]);
  expect(made.status).toBe(USAGE_ERROR);
  expect(made.stderr).toContain(said);
});

test("with one skill, init takes a folder before the case but no misspelling of the skill", async () => {
  const box = withSkill();
  const typo = await box.cli(["init", "commi/a", "--kind", "trigger"]);
  expect(typo.status).toBe(USAGE_ERROR);
  expect(typo.stderr).toContain("did you mean commit/a?");
  expect(fs.existsSync(path.join(box.root, EVALS))).toBe(false);
  const folder = await box.cli(["init", "routing/a", "--kind", "trigger"]);
  expect(folder.status, folder.stderr).toBe(0);
});

test("init creates nested case folders beside SKILL.md", async () => {
  const box = withSkill();
  const made = await box.cli([
    "init",
    "routing/commit-guard",
    "--kind",
    "negative",
  ]);
  expect(made.status, made.stderr).toBe(0);
  const dir = path.join(box.root, EVALS, "routing/commit-guard");
  expect(fs.existsSync(path.join(dir, "prompt.md"))).toBe(true);
  expect(
    JSON.parse(fs.readFileSync(path.join(dir, "case.json"), "utf8")),
  ).toMatchObject({
    kind: "negative",
  });
});

test("init refuses an existing directory and leaves it as it was", async () => {
  const box = withSkill();
  box.write(`${EVALS}/taken/notes.txt`, "mine\n");
  const made = await box.cli(["init", "taken", "--kind", "trigger"]);
  expect(made.status).toBe(USAGE_ERROR);
  expect(made.stderr).toMatch(/already exists/);
  expect(fs.readdirSync(path.join(box.root, EVALS, "taken"))).toEqual([
    "notes.txt",
  ]);
});

test.each([
  "a@b",
  "a,b",
  "_shared",
  "a/_b",
  "../out",
  "a//b",
  "a\0b",
  "a\u001bb",
  "a\u007fb",
  "x".repeat(256),
  "",
])("init refuses the id %j, as a case could not have it", async (id) => {
  const box = sandbox();
  const made = await box.cli(["init", id, "--kind", "trigger"]);
  expect(made.status).toBe(USAGE_ERROR);
  expect(fs.existsSync(path.join(box.root, "evals"))).toBe(false);
});

test("init refuses an id inside another case", async () => {
  const box = withSkill();
  box.write(`${EVALS}/outer/prompt.md`, "x\n");
  const made = await box.cli(["init", "outer/inner", "--kind", "trigger"]);
  expect(made.status).toBe(USAGE_ERROR);
  expect(made.stderr).toMatch(/inside the case outer/);
});

test.each([[[]], [["--kind", "poem"]]])(
  "init needs a known --kind: %j",
  async (flags) => {
    const box = sandbox();
    const made = await box.cli(["init", "fresh", ...flags]);
    expect(made.status).toBe(USAGE_ERROR);
    expect(made.stderr).toMatch(/--kind <kind>[^]*\n {2}trigger +The skill is/);
  },
);

test("init accepts a name that discovery accepts: a space, a dot, 255 bytes", async () => {
  const box = withSkill();
  for (const id of ["a b", "v1.2", "x".repeat(255), "é".repeat(127)]) {
    const made = await box.cli(["init", id, "--kind", "trigger"]);
    expect(made.status, `${id}: ${made.stderr}`).toBe(0);
  }
  expect(loadCases(path.join(box.root, EVALS))).toHaveLength(4);
});

test("init under a folder that is a file exits 2, with no stack", async () => {
  const box = withSkill();
  box.write(`${EVALS}/afile`, "text\n");
  const made = await box.cli(["init", "afile/sub", "--kind", "trigger"]);
  expect(made.status).toBe(USAGE_ERROR);
  expect(made.stderr).toMatch(/cannot create/);
  expect(made.stderr).not.toMatch(/\n\s+at /);
});

test("init echoes no control character of a refused id", async () => {
  const box = sandbox();
  const made = await box.cli(["init", "a\u001b[31mb", "--kind", "trigger"]);
  expect(made.status).toBe(USAGE_ERROR);
  // eslint-disable-next-line no-control-regex
  expect(made.stderr).not.toMatch(/\u001b/);
});

test("init leaves no half-made directory when a write fails", async () => {
  const box = withSkill();
  const real = fs.writeFileSync;
  let writes = 0;
  const spy = vi.spyOn(fs, "writeFileSync").mockImplementation((...args) => {
    writes += 1;
    if (writes === 2) throw new Error("disk full");
    real(...args);
  });
  const made = await box.cli(["init", "half", "--kind", "trigger"]);
  spy.mockRestore();
  expect(made.status).toBe(USAGE_ERROR);
  expect(made.stderr).toMatch(/disk full/);
  expect(fs.existsSync(path.join(box.root, EVALS, "half"))).toBe(false);
  expect(fs.existsSync(path.join(box.root, EVALS))).toBe(false);
});

test("a case directory name with a control character is a load error, as init says", async () => {
  const box = sandbox();
  for (const name of ["a\u001bb"]) {
    box.write(`cases/evals/${name}/prompt.md`, "x\n");
    box.write(`cases/evals/${name}/case.json`, {
      checks: [{ type: "output_contains", text: "x" }],
    });
  }
  const validated = await box.cli([
    "validate",
    "--cases",
    path.join(box.root, "cases", "evals"),
    "--subject",
    "none",
  ]);
  expect(validated.status).toBe(USAGE_ERROR);
  expect(validated.stdout).toMatch(/control character/);
  // eslint-disable-next-line no-control-regex
  expect(validated.stdout).not.toMatch(/\u001b/);
  expect(validated.stdout).toContain('case "cases/a\\u001bb"');
});

test("the id rule names a part over 255 bytes, which no directory can have", () => {
  expect(nameProblem("y".repeat(256))).toMatch(/over 255 bytes/);
  expect(nameProblem("y".repeat(255))).toBeNull();
  expect(idProblem("ok/" + "é".repeat(128))).toMatch(/over 255 bytes/);
});

test("init removes the parent folders it made when a write fails, and still exits 2 when the cleanup fails", async () => {
  const box = withSkill();
  box.write(`${EVALS}/kept/prompt.md`, "x\n");
  const real = fs.writeFileSync;
  const spy = vi.spyOn(fs, "writeFileSync").mockImplementation((...args) => {
    if (String(args[0]).endsWith("case.json")) throw new Error("disk full");
    real(...args);
  });
  const made = await box.cli(["init", "new/deep/leaf", "--kind", "trigger"]);
  expect(made.status).toBe(USAGE_ERROR);
  expect(fs.existsSync(path.join(box.root, EVALS, "new"))).toBe(false);
  expect(fs.existsSync(path.join(box.root, EVALS, "kept/prompt.md"))).toBe(
    true,
  );
  const rm = vi.spyOn(fs, "rmSync").mockImplementation(() => {
    throw new Error("busy");
  });
  const again = await box.cli(["init", "other/leaf", "--kind", "trigger"]);
  rm.mockRestore();
  spy.mockRestore();
  expect(again.status).toBe(USAGE_ERROR);
  expect(again.stderr).toMatch(/disk full/);
});
