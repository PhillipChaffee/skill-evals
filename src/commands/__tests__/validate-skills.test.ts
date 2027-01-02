import { expect, test } from "vitest";
import { plantCase, skillsFolder } from "../../testing/plant.js";
import { sandbox } from "../../testing/sandbox.js";

// Claude Code ships a skill of this name.
const SHIPPED = "code-review";

test("validate warns once for each skill name of a case that an installed harness ships too", async () => {
  const box = sandbox();
  const cases = plantCase(
    box,
    [
      { type: "skill_loaded", anyOf: [SHIPPED, "alpha"] },
      { type: "skill_not_loaded", skill: SHIPPED },
    ],
    { targets: ["simplify"] },
  );
  const subject = skillsFolder(box, "skills", { alpha: "# alpha\n" });
  const ran = await box.cli([
    "validate",
    "--subject",
    subject,
    "--cases",
    cases,
  ]);
  expect(ran.status, ran.stderr).toBe(0);
  const shipped = ran.stdout
    .split("\n")
    .filter((line) => line.includes("is also a skill that claude-code ships"))
    .map((line) => /"([\w-]+)"/.exec(line)?.[1]);
  expect(shipped).toEqual([SHIPPED, "simplify"]);
});
