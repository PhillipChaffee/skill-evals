import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { sandbox } from "../../testing/sandbox.js";
import type { Sandbox } from "../../testing/sandbox.js";

const ID = "greet/morning";
const DIR = "skills/greet/evals/morning";
const PROMPT = `${DIR}/prompt.md`;
const CASE = `${DIR}/case.json`;
const WRITTEN = "Write here a question that the skill changes the answer to.";
const PRICE = "cost unknown";

/**
 * Makes a project with one skill and the case that `init --kind answer` writes for it.
 * @returns The sandbox.
 */
async function fresh(): Promise<Sandbox> {
  const box = sandbox();
  box.write("skills/greet/SKILL.md", "Say hello.");
  const made = await box.cli(["init", ID, "--kind", "answer"]);
  expect(made.status, made.stderr).toBe(0);
  return box;
}

/**
 * Writes what the author would: a prompt, or a pattern.
 * @param box - The sandbox.
 * @param file - The file to change.
 * @param change - The text to replace, and what to put there.
 */
function edit(box: Sandbox, file: string, change: [string, string]): void {
  const where = path.join(box.root, file);
  const text = fs.readFileSync(where, "utf8");
  expect(text).toContain(change[0]);
  fs.writeFileSync(where, text.replace(...change));
}

test("validate names each placeholder that is left, and finds nothing once they are replaced", async () => {
  const box = await fresh();
  const at = (file: string) => path.join(box.root, file);
  const first = await box.cli(["validate"]);
  expect(first.status).toBe(2);
  expect(first.stdout).toContain(
    `problem ${ID}: ${at(PROMPT)} still has the placeholder "${WRITTEN}" that init wrote\n`,
  );
  expect(first.stdout).toContain(
    `problem ${ID}: ${at(CASE)} still has the placeholder "your-pattern" that init wrote\n`,
  );
  expect(first.stdout).toContain("1 cases, 2 problems");
  // A prompt written below the placeholder still holds it.
  edit(box, PROMPT, [WRITTEN, `${WRITTEN}\nSay hello to Ana.`]);
  expect((await box.cli(["validate"])).stdout).toContain("2 problems");
  edit(box, PROMPT, [WRITTEN, ""]);
  edit(box, CASE, ["your-pattern", "hello"]);
  const last = await box.cli(["validate"]);
  expect(last.status, last.stdout).toBe(0);
  expect(last.stdout).toContain("1 cases, 0 problems");
});

test.each([
  ["run", ["run", "--a", "none"]],
  ["score", ["score"]],
  ["score --dry-run", ["score", "--dry-run"]],
  ["plan", ["plan", "--subject", "."]],
])(
  "%s refuses a case with placeholders in one line, before it names a price",
  async (_name, args) => {
    const box = await fresh();
    const refused = await box.cli(args);
    expect(refused.status).toBe(2);
    expect(refused.stderr).toBe(
      `skill-evals: ${path.join(box.root, PROMPT)} still has the placeholder "${WRITTEN}" that init wrote; replace it before you run the case (1 more: see \`skill-evals validate\`)\n`,
    );
    expect(refused.stdout).not.toContain(PRICE);
    edit(box, PROMPT, [WRITTEN, "Say hello to Ana."]);
    expect((await box.cli(args)).stderr).toContain('"your-pattern"');
    edit(box, CASE, ["your-pattern", "hello"]);
    const ready = await box.cli(args);
    expect(ready.stdout + ready.stderr).toContain(PRICE);
  },
);

test("a case that the selection leaves out does not stop the others", async () => {
  const box = await fresh();
  box.write("skills/greet/evals/done/prompt.md", "Say hello to Ana.");
  box.write("skills/greet/evals/done/case.json", {
    checks: [{ type: "output_contains", text: "hello" }],
  });
  const one = await box.cli(["score", "--dry-run", "--case", "greet/done"]);
  expect(one.status, one.stderr).toBe(0);
});
