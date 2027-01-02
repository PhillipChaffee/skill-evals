import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { callPart, numbered, resultPart } from "../../transcript.js";
import type { ToolKind } from "../../harnesses/shared.js";
import { compared, readJson } from "../../testing/delta.js";
import { script } from "../../testing/plant.js";
import { readResults, sandbox } from "../../testing/sandbox.js";
import type { Sandbox } from "../../testing/sandbox.js";
import { spendLines } from "../../commands/spend.js";
import { openedField, skillsLacking } from "../opened.js";

const ANSWERED = { type: "output_contains", text: "hello" };
const TEXT = "---\nname: bro\ndescription: Talk like a bro.\n---\nSay bro.\n";
const FILE = "/tmp/home-Ab12cD/.claude/skills/bro/SKILL.md";
const CAT = `cat ${FILE}`;
const SECTION = "## Runs without the skill that found one of its name";

/** A tool call of a run without the skill, and what it returned. */
interface Seen {
  kind: ToolKind;
  input: Record<string, unknown>;
  output: string;
  isError?: boolean;
}

/**
 * Finds what one call opened.
 * @param seen - The call.
 * @returns The record's field.
 */
const after = (seen: Seen) =>
  openedField(
    numbered([
      callPart(
        { Tool: seen.kind },
        { callId: "c1", name: "Tool", input: seen.input },
      ),
      resultPart("c1", seen.output, { isError: seen.isError ?? false }),
    ]),
    ["bro"],
  );
const shell = (command: string, output: string): Seen => ({
  kind: "shell",
  input: { command },
  output,
});
const read = (file: string, output: string): Seen => ({
  kind: "read",
  input: { file_path: file },
  output,
});

test.each([
  ["a cat", shell(`ls /tmp; ${CAT}`, TEXT)],
  ["a cat of one part", shell(`sed -n 5,9p ${FILE}`, "Say bro")],
  ["a read with line numbers", read(FILE, "1\t---\n2\tname: bro")],
  [
    "a search that prints what it finds",
    shell(
      "find / -name SKILL.md -exec cat {} +",
      `---\nname: other\n---\nHi\n${TEXT}`,
    ),
  ],
])("%s of the skill is a read", (_what, seen) => {
  expect(after(seen)).toEqual({ openedSkills: ["bro"] });
});

// What agents without a skill did in real runs, in which they got none of its text.
test.each([
  ["a search", shell('find / -iname "*bro*"', FILE)],
  ["a listing", shell(`ls -la ${FILE}`, `-rw-r--r-- ${FILE}`)],
  ["a package", shell("cat node_modules/bro/index.js", "x")],
  ["a YAML file", shell("cat ci.yml", "name: bro\non: push\n")],
  [
    "a file of that name",
    { kind: "edit", input: { file_path: "/tmp/p/bro.md" }, output: "written" },
  ],
  [
    "another skill",
    read("/x/skills/big-bro/SKILL.md", "---\nname: big-bro\n---"),
  ],
  ["a read that failed", { ...read(FILE, "No such file"), isError: true }],
] satisfies [string, Seen][])("%s is no read", (_what, seen) => {
  expect(after(seen)).toEqual({});
});

test("a call whose result the stream does not show is judged by its input, and a long output is read fast", () => {
  const call = callPart(
    { Read: "read" },
    { callId: "c1", name: "Read", input: { file_path: FILE } },
  );
  expect(openedField(numbered([call]), ["bro"])).toEqual({
    openedSkills: ["bro"],
  });
  const began = Date.now();
  const digits = "1 2 3\n".repeat(200_000);
  expect(after(shell("seq 9", `${digits}${"-".repeat(200_000)}`))).toEqual({});
  expect(after(shell("seq 9", `${digits}${TEXT}`))).toEqual({
    openedSkills: ["bro"],
  });
  expect(Date.now() - began).toBeLessThan(2000);
});

test("the line before the runs counts the skills when there are more", () => {
  const lines = spendLines({
    cases: [],
    model: null,
    uncounted: null,
    maxCost: undefined,
    resumed: null,
    findable: ["bro", "wave"],
  });
  expect(lines.at(-1)).toContain(
    "nothing hides the 2 skills from the agent that runs without them",
  );
});

test("a subject lacks the skills that only others have", () => {
  const side = (label: string, skills: string[]) => ({
    label,
    spec: label,
    kind: "skills" as const,
    skills,
  });
  const none = side("a", []);
  const kit = side("b", ["wave", "bro"]);
  expect(skillsLacking("a", [none, kit])).toEqual(["bro", "wave"]);
  expect(skillsLacking("b", [none, kit])).toEqual([]);
});

/**
 * Compares no skill with one, where the agent without it reads the skill in two of its five runs.
 * @param box - The sandbox.
 * @param flags - More flags.
 * @returns What `compared` returns.
 */
function found(box: Sandbox, flags: string[] = []) {
  script(box, "none", {
    match: { plugin: false },
    turns: [
      [
        {
          onStart: [2, 4],
          step: {
            call: { name: "Bash", input: { command: CAT }, output: TEXT },
          },
        },
        { final: "hello" },
      ],
    ],
  });
  script(box, "skill", {
    match: { plugin: true },
    turns: [[{ final: "hello" }]],
  });
  return compared(box, { checks: [ANSWERED], a: "none", flags });
}

test("the report counts the runs without the skill that read it, and they stay valid", async () => {
  const box = sandbox();
  const { ran, out, results } = await found(box, ["--report", "md,html"]);
  expect(ran.status, ran.stderr).toBe(0);
  expect(ran.stdout).toContain(SECTION);
  expect(ran.stdout).toContain(
    "- claude-code cases/restate: the agent of A read a skill named bro in 2 of 5 runs",
  );
  expect(ran.stdout).toContain("--sandbox hides the project, your home");
  expect(fs.readFileSync(path.join(out, "report.html"), "utf8")).toContain(
    "the agent of A read a skill named bro in 2 of 5 runs",
  );
  expect(
    results?.records
      .filter(({ openedSkills }) => openedSkills !== undefined)
      .map(({ subject, rep, score }) => [subject, rep, score]),
  ).toEqual([
    ["a", 2, 1],
    ["a", 4, 1],
  ]);
});

test("rejudge finds them in the transcripts of an earlier directory", async () => {
  const box = sandbox();
  const { out } = await found(box);
  for (const file of ["results.json", "results.jsonl"]) {
    const where = path.join(out, file);
    const text = fs.readFileSync(where, "utf8");
    fs.writeFileSync(
      where,
      text.replaceAll(/"openedSkills":\s*\[\s*"bro"\s*\],/g, ""),
    );
  }
  const counted = (results: ReturnType<typeof readResults>) =>
    results.records.filter((record) => record.openedSkills).length;
  expect(counted(readResults(out))).toBe(0);
  const cases = path.join(box.root, "cases", "evals");
  const again = await box.cli(["rejudge", out, "--cases", cases]);
  expect(again.stdout).toContain(
    "the agent of A read a skill named bro in 2 of 5 runs",
  );
  expect(
    counted(
      readJson(out, "results.rejudged.json") as ReturnType<typeof readResults>,
    ),
  ).toBe(2);
});

test("before a paid comparison with no skill one line says that the skill can be found", async () => {
  const box = sandbox();
  const { ran } = await found(box);
  const line = `skill-evals: nothing hides the skill bro from the agent that runs without it; ${process.platform === "darwin" ? "--sandbox does not hide files on macOS" : "--sandbox hides the project, your home and the temp directories"}\n`;
  expect(ran.stderr.split(line)).toHaveLength(2);
  const scored = await box.cli([
    ...["score", "--subject", path.join(box.root, "plugin-beta")],
    ...["--cases", path.join(box.root, "cases", "evals"), "--reps", "1"],
    ...["--out", path.join(box.root, "one")],
  ]);
  expect(scored.stderr).not.toContain("nothing hides");
});
