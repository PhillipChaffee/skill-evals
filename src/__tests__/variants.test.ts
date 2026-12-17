import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { loadCases } from "../cases/cases.js";
import { plant } from "../testing/nested.js";
import type { Sandbox } from "../testing/sandbox.js";
import { readResults, sandbox, seenBy } from "../testing/sandbox.js";

const TO_LITE = "cases/to*lite";

const TONE = "tone";
const POLITE = "tone@polite";
const PUSHY = "tone@pushy";
const PUSHY_PROMPT = "JUST DO IT";
const USAGE_ERROR = 2;
const idOf = (name: string): string => `cases/${name}`;

/**
 * Plants the case that most tests here use: one paraphrase and one pressure variant over one fixture.
 * @param box - The sandbox.
 * @returns The cases directory.
 */
const planted = (box: Sandbox): string =>
  plant(box, TONE, {
    variants: [
      { id: "polite", promptAppend: "Please be polite." },
      { id: "pushy", prompt: PUSHY_PROMPT, tags: ["pressure"] },
    ],
    tags: ["core"],
  });

/**
 * Runs a command on the planted cases.
 * @param box - The sandbox.
 * @param command - `list` or `score`.
 * @param flags - More flags.
 * @returns The command's result.
 */
const cli = (box: Sandbox, command: string, ...flags: string[]) =>
  box.cli([
    command,
    ...(command === "score" ? ["--subject", "none", "--reps", "1"] : []),
    "--cases",
    path.join(box.root, "cases", "evals"),
    ...flags,
  ]);

const listed = (stdout: string): string[] =>
  [...stdout.matchAll(/^- (.+): \d+ checks$/gm)].map((match) => match[1] ?? "");

test("a variant is addressable as id@variant and appends to the prompt", async () => {
  const box = sandbox();
  planted(box);
  expect(listed((await cli(box, "list")).stdout)).toEqual([
    idOf(POLITE),
    idOf(PUSHY),
  ]);
  const outDir = path.join(box.root, "results");
  const scored = await cli(box, "score", "--out", outDir);
  expect(scored.status, scored.stderr).toBe(0);
  const { records } = readResults(outDir);
  const promptOf = (id: string) =>
    seenBy(records.find((one) => one.caseId === idOf(id))?.finalText ?? "")
      .prompt;
  expect(promptOf(POLITE).endsWith("do it\n\nPlease be polite.")).toBe(true);
  expect(promptOf(PUSHY)).toBe(PUSHY_PROMPT);
  expect(records.map((one) => one.caseId)).not.toContain(idOf(TONE));
  const only = await cli(box, "list", "--case", idOf(POLITE));
  expect(listed(only.stdout)).toEqual([idOf(POLITE)]);
  expect(listed((await cli(box, "list", "--case", idOf(TONE))).stdout)).toEqual(
    [idOf(POLITE), idOf(PUSHY)],
  );
  expect(
    listed((await cli(box, "list", "--not-case", "**@pushy")).stdout),
  ).toEqual([idOf(POLITE)]);
});

test("a variant's tags are added to the case's tags, and tag filters see the merged tags", async () => {
  const box = sandbox();
  planted(box);
  const tagged = (...flags: string[]) =>
    cli(box, "list", ...flags).then((result) => listed(result.stdout));
  expect(await tagged("--tag", "pressure")).toEqual([idOf(PUSHY)]);
  expect(await tagged("--tag-all", "core,pressure")).toEqual([idOf(PUSHY)]);
  expect(await tagged("--not-tag", "pressure")).toEqual([idOf(POLITE)]);
  const [, pushy] = loadCases(path.join(box.root, "cases", "evals"));
  expect(pushy?.tags).toEqual(["core", "pressure"]);
  expect(pushy).toMatchObject({ base: TONE, variant: "pushy" });
});

test("a case without variants has base = id, variant null", async () => {
  const box = sandbox();
  plant(box, "plain");
  const outDir = path.join(box.root, "results");
  await cli(box, "score", "--out", outDir);
  expect(readResults(outDir).caseMeta["cases/plain"]).toMatchObject({
    base: "cases/plain",
    variant: null,
  });
});

const BAD_FILE = "ROOT/cases/evals/bad/case.json";

/**
 * Loads a case with the given variants and reports why it failed.
 * @param variants - The `variants` key.
 * @param prompt - What prompt.md holds, or null for no file.
 * @returns The error message with the sandbox's root written as ROOT, or an empty text when the case loaded.
 */
function failure(
  variants: unknown,
  prompt: string | null = "# base\n\ntext\n",
) {
  const box = sandbox();
  box.write("cases/evals/bad/case.json", {
    checks: [{ type: "output_contains", text: "x" }],
    ...(variants !== undefined && { variants }),
  });
  if (prompt !== null) box.write("cases/evals/bad/prompt.md", prompt);
  try {
    loadCases(path.join(box.root, "cases", "evals"));
  } catch (error) {
    return (error as Error).message.replaceAll(box.root, "ROOT");
  }
  return "";
}

test("a variant needs exactly one prompt source, a valid unique id and known keys", () => {
  const one = `${BAD_FILE} variants[0]: a variant needs exactly one of "prompt", "promptAppend" and "turns"`;
  expect(failure([{ id: "a" }])).toBe(one);
  expect(failure([{ id: "a", prompt: "x", promptAppend: "y" }])).toBe(one);
  expect(failure([{ id: "A b", prompt: "x" }])).toBe(
    `${BAD_FILE} variants[0]: "id" must be a slug: lowercase letters, digits and hyphens, starting with a letter or digit`,
  );
  expect(
    failure([
      { id: "a", prompt: "x" },
      { id: "a", prompt: "y" },
    ]),
  ).toBe(`${BAD_FILE} variants[1]: duplicate variant id "a"`);
  expect(failure([{ id: "a", prompt: "x", color: 1 }])).toBe(
    `${BAD_FILE} variants[0]: unknown key "color" for a variant; allowed: id, prompt, promptAppend, turns, tags`,
  );
  expect(failure([])).toBe(`${BAD_FILE}: "variants" must not be empty`);
  expect(failure("no")).toBe(
    `${BAD_FILE}: "variants" must be a list of objects`,
  );
  expect(failure([{ id: "a", prompt: "  " }])).toBe(
    `${BAD_FILE} variants[0]: prompt is empty`,
  );
  expect(failure([{ id: "a", promptAppend: "  " }])).toBe(
    `${BAD_FILE} variants[0]: promptAppend is empty`,
  );
});

test("promptAppend needs a prompt.md with text; a variant that sets prompt does not, even beside an empty one", () => {
  const needs = `${BAD_FILE} variants[0]: "promptAppend" needs a prompt.md with text to append to`;
  expect(failure([{ id: "a", promptAppend: "y" }], null)).toBe(needs);
  expect(failure([{ id: "a", promptAppend: "y" }], "")).toBe(needs);
  expect(failure([{ id: "a", prompt: "y", "x-note": 1 }], null)).toBe("");
  expect(failure([{ id: "a", prompt: "y" }], "")).toBe("");
  expect(failure(undefined, "")).toBe("case bad: prompt.md is empty");
  expect(failure(undefined, null)).toBe(
    'case bad: no prompt source; add a prompt.md, or list "turns"',
  );
});

test('"variants" of the wrong type reports that, even with no prompt.md', () => {
  expect(failure("no", null)).toBe(
    `${BAD_FILE}: "variants" must be a list of objects`,
  );
});

test("a variant tag that repeats a case tag is listed once", () => {
  const box = sandbox();
  plant(box, TONE, {
    tags: ["core", "pressure"],
    variants: [{ id: "a", prompt: "p", tags: ["pressure", "extra"] }],
  });
  const [only] = loadCases(path.join(box.root, "cases", "evals"));
  expect(only?.tags).toEqual(["core", "pressure", "extra"]);
});

test("a broken case beside the selected variant does not fail --case id@variant", async () => {
  const box = sandbox();
  plant(box, "good", {
    variants: [
      { id: "v1", prompt: "a" },
      { id: "v2", prompt: "b" },
    ],
  });
  box.write("cases/evals/broken/prompt.md", "x\n");
  box.write("cases/evals/broken/case.json", { checks: [] });
  const one = await cli(box, "list", "--case", "cases/good@v1");
  expect(one.status, one.stderr).toBe(0);
  expect(listed(one.stdout)).toEqual(["cases/good@v1"]);
  expect(
    loadCases(path.join(box.root, "cases", "evals"), "good@v2"),
  ).toHaveLength(1);
  const wide = await cli(box, "list", "--case", "**@v1");
  expect(wide.status).toBe(USAGE_ERROR);
});

test("a variant run writes its files under <out>/<harness>/<case>@<variant>/", async () => {
  const box = sandbox();
  planted(box);
  const outDir = path.join(box.root, "results");
  await cli(box, "score", "--out", outDir);
  expect(
    fs.existsSync(
      path.join(outDir, "claude-code/cases/tone@polite/subject1.final.md"),
    ),
  ).toBe(true);
  expect(fs.existsSync(path.join(outDir, "claude-code/cases/tone"))).toBe(
    false,
  );
});

test("a wildcard glob that only a variant id matches still selects it, and reads variant cases it must", async () => {
  const box = sandbox();
  plant(box, "tool", { variants: [{ id: "lite", prompt: "a" }] });
  plant(box, "other");
  box.write("cases/evals/broken/prompt.md", "x\n");
  box.write("cases/evals/broken/case.json", { checks: [] });
  const found = await cli(box, "list", "--case", TO_LITE);
  expect(found.status, found.stderr).toBe(0);
  expect(listed(found.stdout)).toEqual(["cases/tool@lite"]);
  box.write("cases/evals/tox/prompt.md", "x\n");
  box.write("cases/evals/tox/case.json", {
    checks: [],
    variants: [{ id: "q", prompt: "p" }],
  });
  const failed = await cli(box, "list", "--case", TO_LITE);
  expect(failed.status).toBe(USAGE_ERROR);
  expect(failed.stderr).toContain(
    'tox/case.json: "checks" must be a non-empty array',
  );
  box.write("cases/evals/tox/case.json", "{ not json");
  const unparsed = await cli(box, "list", "--case", TO_LITE);
  expect(unparsed.status).toBe(USAGE_ERROR);
  expect(unparsed.stderr).toContain("case cases/tox:");
});

test("a prefix glob never reads an unrelated variant case, and a glob that starts with a wildcard still does", async () => {
  const box = sandbox();
  plant(box, "tool", { variants: [{ id: "lite", prompt: "a" }] });
  box.write("cases/evals/other/prompt.md", "x\n");
  box.write("cases/evals/other/case.json", {
    checks: [],
    variants: [{ id: "q", prompt: "p" }],
  });
  const prefixed = await cli(box, "list", "--case", "cases/to*");
  expect(prefixed.status, prefixed.stderr).toBe(0);
  expect(listed(prefixed.stdout)).toEqual(["cases/tool@lite"]);
  const open = await cli(box, "list", "--case", "cases/*lite");
  expect(open.status).toBe(USAGE_ERROR);
  expect(open.stderr).toContain('other/case.json: "checks" must be');
});
