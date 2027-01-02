import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { EXIT } from "../exit-codes.js";
import { plantCase, plugin } from "../testing/plant.js";
import { sandbox } from "../testing/sandbox.js";

const MARK = "\uFEFF";

test("a byte order mark before the JSON of a case and of the config is no fault", async () => {
  const box = sandbox();
  const owned = plugin(box, "plugin-owned", { answer: "fixed" });
  const cases = plantCase(box, [{ type: "output_contains", text: "fixed" }]);
  const file = path.join(cases, "restate", "case.json");
  fs.writeFileSync(file, MARK + fs.readFileSync(file, "utf8"));
  box.write("skill-evals.config.json", `${MARK}{"reps": 1}`);
  const ran = await box.cli(["score", "--subject", owned, "--cases", cases]);
  expect(ran.status, ran.stderr).toBe(EXIT.ok);
  expect(ran.stderr).toContain("score 1.00 [1/1]");
});
