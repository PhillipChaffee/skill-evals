import { expect, test } from "vitest";
import { globsOf, materialFor } from "../judge/judge-render.js";
import { dirsWith } from "../testing/outcome.js";

const NONE = { created: [], modified: [], deleted: [] };
const BIG = "x".repeat(19_000);

/**
 * Shows a check that names no files what a run left.
 * @param files - Path to content, in the workspace.
 * @param left - What the run did to them, and the input files.
 * @param left.created - The files it created.
 * @param left.modified - The files it modified.
 * @param left.deleted - The files it deleted.
 * @param left.inputs - The input files.
 * @returns The text that the judge is shown.
 */
function shown(
  files: Record<string, string>,
  left: {
    created?: string[];
    modified?: string[];
    deleted?: string[];
    inputs?: string[];
  },
): string {
  const { inputs = [], ...changed } = left;
  return (
    materialFor(
      { sees: ["files"] },
      {
        transcript: [],
        workspace: dirsWith(files).workspace,
        changed: { ...NONE, ...changed },
        inputs,
      },
    ).files ?? ""
  );
}

test("a check that names no files sees what the run created, modified and deleted, and its input", () => {
  const text = shown(
    { "deep/a.txt": "AAA", "z.txt": "ZZZ", "in.csv": "III", "same.txt": "no" },
    {
      created: ["deep/a.txt"],
      modified: ["z.txt"],
      deleted: ["old.txt"],
      inputs: ["in.csv"],
    },
  );
  expect(text.split("\n").slice(0, 4)).toEqual([
    "Input files: in.csv",
    "Created by the run: deep/a.txt",
    "Modified by the run: z.txt",
    "Deleted by the run: old.txt",
  ]);
  const order = ["ZZZ", "AAA", "III"].map((each) => text.indexOf(each));
  expect(order).toEqual([...order].sort((a, b) => a - b));
  expect(order).not.toContain(-1);
  expect(text).not.toContain("same.txt");
});

test("a run that changed nothing says so", () => {
  expect(shown({ "a.txt": "a" }, {})).toBe(
    [
      "Input files: none",
      "Created by the run: none",
      "Modified by the run: none",
      "Deleted by the run: none",
    ].join("\n"),
  );
});

test("an input that the run modified is shown once", () => {
  const text = shown(
    { "in.csv": "III" },
    { modified: ["in.csv"], inputs: ["in.csv"] },
  );
  expect(text.split("III")).toHaveLength(2);
});

test("files that do not fit are named, and a smaller one after them is still shown", () => {
  const names = ["a.txt", "b.txt", "c.txt", "d.txt"];
  const files = Object.fromEntries(names.map((name) => [name, BIG]));
  const text = shown(
    { ...files, "e.txt": "SMALL" },
    { created: [...names, "e.txt"] },
  );
  expect(text).toContain("SMALL");
  expect(text).toMatch(/1 files are not shown, for lack of room: d\.txt/);
});

test("by-products are counted and left out", () => {
  const text = shown(
    { "app/__pycache__/a.pyc": "PYC", "b.txt": "B" },
    { created: ["app/__pycache__/a.pyc", "b.txt"] },
  );
  expect(text).toContain("Created by the run: b.txt\n");
  expect(text).toMatch(/1 files under \.git, node_modules/);
  expect(text).not.toContain("PYC");
});

test("a file whose name has glob characters stands for itself", () => {
  const text = shown(
    { "a[1].txt": "ONE", "a1.txt": "TWO" },
    { created: ["a[1].txt"] },
  );
  expect(text).toContain("ONE");
  expect(text).not.toContain("TWO");
});

test("a check that names files sees those only", () => {
  const left = { changed: { ...NONE, created: ["a"] }, inputs: ["b"] };
  expect(globsOf(["c"], left)).toEqual(["c"]);
  expect(globsOf(undefined, left)).toEqual(["a", "b"]);
});
