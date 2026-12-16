import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { sandbox } from "./sandbox.js";

test("writing a case plants its skill", () => {
  const box = sandbox();
  box.write("cases/evals/a/prompt.md", "x");
  expect(
    fs.readFileSync(path.join(box.root, "cases/SKILL.md"), "utf8"),
  ).toMatch(/^---\nname: cases\n/);

  box.write("skills/greet/SKILL.md", "mine");
  box.write("skills/greet/evals/b/prompt.md", "x");
  expect(
    fs.readFileSync(path.join(box.root, "skills/greet/SKILL.md"), "utf8"),
  ).toBe("mine");

  const other = sandbox();
  other.write("notes/a.md", "x");
  const files = fs.readdirSync(other.root, { recursive: true }).map(String);
  expect(files.filter((file) => path.basename(file) === "SKILL.md")).toEqual(
    [],
  );
});
