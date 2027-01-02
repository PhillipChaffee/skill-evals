import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import type { LoadOptions } from "../cases/cases.js";
import { inputAt } from "../cases/case-inputs.js";
import { loadCases } from "../cases/cases.js";
import { inputHash } from "../input-hash.js";
import { caseHash } from "../run/run-key.js";
import { ASSERTIONS, SALES, plantEvals } from "../testing/evals-file.js";
import { sandbox } from "../testing/sandbox.js";

const BARE = "sales_2025.csv";
const PREFIX = { prefix: "csv" };
const RUN = { harness: "claude-code", model: undefined };

/**
 * Loads the cases of a planted `evals.json`.
 * @param entries - The `evals` list.
 * @param options - How to load.
 * @returns The cases.
 */
const loaded = (entries: unknown[], options: LoadOptions = PREFIX) =>
  loadCases(plantEvals(sandbox(), entries), "**", options);

/**
 * Loads an entry that is `SALES` but for some keys.
 * @param keys - The keys to replace.
 * @returns Its case.
 */
function sales(keys: Record<string, unknown> = {}) {
  const [one] = loaded([{ ...SALES, ...keys }]);
  if (!one) throw new Error("no case");
  return one;
}

const rubrics = (checks: { rubric?: unknown }[]) =>
  checks.map(({ rubric }) => (rubric as { pass: string }).pass);

test("the guide's entry loads as it is, with one pass-or-fail check for each assertion", () => {
  const one = sales({ assertions: ASSERTIONS });
  expect(one.id).toBe("csv/1");
  expect(one.prompt).toBe(SALES.prompt);
  expect(one.expected).toBe(SALES.expected_output);
  expect(one.targets).toEqual(["csv"]);
  expect(rubrics(one.checks)).toEqual(ASSERTIONS);
  for (const check of one.checks) {
    expect(check).toMatchObject({
      type: "judge",
      scale: "binary",
      weight: 1,
      sees: ["final", "transcript", "files"],
    });
  }
});

test("an entry without assertions is graded on its expected output", () => {
  expect(rubrics(sales().checks)).toEqual([
    `The run produced this result: ${SALES.expected_output}`,
  ]);
  expect(rubrics(sales({ assertions: [] }).checks)).toHaveLength(1);
});

test("expectations is another name for assertions", () => {
  expect(rubrics(sales({ expectations: ASSERTIONS }).checks)).toEqual(
    ASSERTIONS,
  );
});

test.each([
  ["from the skill's folder", "evals/files/sales_2025.csv"],
  ["from evals/", "files/sales_2025.csv"],
  ["from evals/files/", BARE],
])("an input file named %s goes where the prompt says", (_from, reference) => {
  expect(sales({ files: [reference] }).inputs?.map((one) => one.path)).toEqual([
    "data/sales_2025.csv",
  ]);
});

test.each([
  ["Sum sales_2025.csv.", BARE],
  ["Sum `./in/sales_2025.csv`!", "in/sales_2025.csv"],
])("the prompt %j names its input, so it stays as written", (prompt, at) => {
  const one = sales({ prompt });
  expect(one.prompt).toBe(prompt);
  expect(one.inputs?.map((input) => input.path)).toEqual([at]);
});

test.each([
  "Sum the sales.",
  "Sum a/sales_2025.csv or b/sales_2025.csv.",
  "Sum /tmp/sales_2025.csv.",
  "Sum ../up/sales_2025.csv.",
])("the prompt %j gets a line that names the input", (prompt) => {
  const one = sales({ prompt });
  expect(one.inputs?.map((input) => input.path)).toEqual([BARE]);
  expect(one.prompt).toBe(`${prompt}\n\nInput files: sales_2025.csv`);
});

test.each([
  [{ prompt: undefined }, /has no "prompt"/],
  [{ prompt: 3 }, /"prompt" must be text/],
  [{ expected_output: " " }, /nothing to grade/],
  [{ assertions: "one" }, /must be a list/],
  [{ assertions: ["a"], expectations: ["b"] }, /two names of one list/],
  [{ assertions: [{ type: "contains" }] }, /assertion 1 is not text/],
  [{ files: "a.csv" }, /"files" must be a list/],
  [{ files: [7] }, /input file 7 is not a file/],
  [{ files: ["gone.csv"] }, /"gone.csv" is not a file/],
  [{ files: ["files"] }, /is not a file/],
  [{ files: ["evals/evals.json"] }, /is not a file/],
  [{ files: ["SKILL.md"] }, /is not a file/],
  [{ files: ["../../outside.txt"] }, /is not a file/],
  [
    { files: [BARE, "files/sales_2025.csv"] },
    /would both go to data\/sales_2025.csv/,
  ],
])("an entry with %j does not load", (keys, message) => {
  expect(() => sales(keys)).toThrow(message);
});

test("an input file may not be a link that leads out of evals/", () => {
  const box = sandbox();
  const evals = plantEvals(box, [{ ...SALES, files: ["files/link.csv"] }]);
  box.write("secret.txt", "secret");
  fs.symlinkSync(
    path.join(box.root, "secret.txt"),
    path.join(evals, "files/link.csv"),
  );
  expect(() => loadCases(evals)).toThrow(/is not a file in/);
});

test("--lenient drops an assertion that is not text, and says so", () => {
  const warnings: string[] = [];
  const [one] = loaded(
    [{ ...SALES, assertions: [{ type: "contains" }, "It adds up"] }],
    { lenient: true, onWarning: (text) => warnings.push(text) },
  );
  expect(rubrics(one?.checks ?? [])).toEqual(["It adds up"]);
  expect(warnings).toEqual([
    expect.stringMatching(/assertion 1 is not text.*left out/),
  ]);
});

test("keys that nothing reads get one warning for the whole file", () => {
  const warnings: string[] = [];
  const entries = [1, 2].map((id) => ({ ...SALES, id, setup: "x", name: "y" }));
  loaded(entries, { onWarning: (text) => warnings.push(text) });
  expect(warnings).toEqual([expect.stringMatching(/no effect: setup, name$/)]);
});

test("one bad id is a fault of its own, and the other entries load", () => {
  const faults: string[] = [];
  const ids = [undefined, 1.5, "a/b", "a@b", "_x", "ok", "ok", 1, "1"];
  const cases = loaded(
    ids.map((id) => ({ ...SALES, id })),
    { ...PREFIX, onError: (_where, message) => faults.push(message) },
  );
  expect(cases.map(({ id }) => id)).toEqual(["csv/1", "csv/ok"]);
  expect(faults).toHaveLength(7);
  expect(() => loaded([{ ...SALES, id: "a/b" }])).toThrow(/evals\[0\]/);
});

test.each([["{"], ["[]"], ['{"evals": 1}'], ["null"]])(
  "a file that holds %s is a fault that names it",
  (text) => {
    const box = sandbox();
    const evals = plantEvals(box, []);
    fs.writeFileSync(path.join(evals, "evals.json"), text);
    expect(() => loadCases(evals)).toThrow(/evals\.json: /);
    const faults: string[] = [];
    expect(() =>
      loadCases(evals, "**", { onError: (where) => faults.push(where) }),
    ).toThrow(/no case in/);
    expect(faults).toEqual([path.join(evals, "evals.json")]);
  },
);

test("a fault in an entry that is not chosen is no fault", () => {
  const box = sandbox();
  const evals = plantEvals(box, [SALES, { id: "broken" }]);
  expect(loadCases(evals, "1").map(({ id }) => id)).toEqual(["1"]);
  expect(loadCases(evals, "{1,2}*").map(({ id }) => id)).toEqual(["1"]);
});

test("an entry's hashes follow its own content and its input, and nothing else", () => {
  const box = sandbox();
  const hashes = (entries: unknown[]) => {
    const [one] = loadCases(plantEvals(box, entries), "1");
    if (!one) throw new Error("no case");
    return [caseHash(one), inputHash(one, RUN)];
  };
  const other = { ...SALES, id: 2 };
  const [whole, seen] = hashes([SALES, other]);
  expect(hashes([{ ...other, prompt: "Else." }, SALES])).toEqual([whole, seen]);
  const [graded, asked] = hashes([{ ...SALES, assertions: ASSERTIONS }]);
  expect(graded).not.toBe(whole);
  expect(asked).toBe(seen);
  const evals = plantEvals(box, [SALES]);
  box.write("csv/evals/files/sales_2025.csv", "month,revenue\njan,99\n");
  const [edited] = loadCases(evals);
  if (!edited) throw new Error("no case");
  expect(caseHash(edited)).not.toBe(whole);
  expect(inputHash(edited, RUN)).not.toBe(seen);
});

test("a file without a skill_name gives cases that name no skill", () => {
  const [one] = loadCases(plantEvals(sandbox(), [SALES], {}));
  expect(one?.targets).toEqual([]);
});

test("an entry that is not an object is a fault", () => {
  expect(() => loaded(["text"])).toThrow(/evals\[0\]/);
});

test("an input file is never in the way of a rule in the home directory", () => {
  const inputs = [{ source: "/evals/files/a.md", path: "rules/a.md" }];
  const rule = { path: "rules/a.md", area: "rules" };
  expect(inputAt(inputs, { root: "home", ...rule })).toBeNull();
  expect(inputAt(inputs, { root: "workspace", ...rule })).toBe(
    "/evals/files/a.md",
  );
});
