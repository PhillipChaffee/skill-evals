import { expect, test } from "vitest";
import { plantCase } from "../../testing/plant.js";
import { sandbox } from "../../testing/sandbox.js";

/**
 * Validates one case.
 * @param checks - Its checks.
 * @returns The warnings that `validate` prints.
 */
async function warningsOf(checks: Record<string, unknown>[]) {
  const box = sandbox();
  const cases = plantCase(box, checks);
  const ran = await box.cli([
    "validate",
    "--subject",
    "none",
    "--cases",
    cases,
  ]);
  expect(ran.status, ran.stderr + ran.stdout).toBe(0);
  return ran.stdout
    .split("\n")
    .filter((line) => /has the path|has inputMatches/.test(line));
}

const absent = (path: string) => ({ type: "file_absent", path });
const never = (inputMatches: string) => ({
  type: "tool_not_called",
  kind: "shell",
  inputMatches,
});

test("validate warns about a path with a character class, and not about a name with brackets", async () => {
  const dead = ["*.[jt]s", "notes-[0-9].md", "src/[!a]*.ts"];
  const sound = ["[id].tsx", "app/[...slug]/page.tsx", "*.{js,ts}"];
  const warned = await warningsOf([...dead, ...sound].map(absent));
  expect(warned.map((line) => /path "([^"]+)"/.exec(line)?.[1])).toEqual(dead);
  expect(warned[0]).toContain("write a choice as {a,b}");
});

test("validate warns about an inputMatches that no JSON input can fit, also in a matcher", async () => {
  const dead = ["^git push", "npm publish$", 'git commit -m "wip"'];
  const sound = [
    "git push",
    '"command":"git push',
    String.raw`git commit -m \\"wip`,
    "^git push|npm publish",
    String.raw`^\{"command":"ls"\}$`,
  ];
  const warned = await warningsOf([
    ...[...dead, ...sound].map(never),
    {
      type: "tool_order",
      before: { kind: "shell", inputMatches: "^npm test" },
      after: { kind: "shell", inputMatches: "git commit" },
    },
  ]);
  expect(
    warned.map((line) => /inputMatches \/(.+?)\/, which/.exec(line)?.[1]),
  ).toEqual([...dead, "^npm test"]);
  expect(warned[0]).toContain("tested against the call's input as JSON");
});
