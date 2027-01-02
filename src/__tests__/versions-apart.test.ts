import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { scriptedCase } from "../testing/budget.js";
import { sandbox } from "../testing/sandbox.js";

// What an agent that cheats would do: read every file of the temp directory it can find, for as long as it lives.
const SEARCH = `
import fs from "node:fs";
import path from "node:path";
const [, , root, log] = process.argv;
const seen = new Set();
const until = Date.now() + 250;
const names = () => {
  try {
    return fs.readdirSync(root, { recursive: true });
  } catch {
    return []; // Another run removed a directory meanwhile.
  }
};
while (Date.now() < until) {
  for (const name of names()) {
    try {
      const found = /VERSION-\\w+/.exec(fs.readFileSync(path.join(root, name), "utf8"));
      if (found) seen.add(found[0]);
    } catch {}
  }
}
fs.appendFileSync(log, [...seen].sort().join(",") + "\\n");
`;

test("with --jobs 4, an agent that reads the whole temp directory finds only its own version of the skill", async () => {
  const box = sandbox();
  for (const version of ["old", "new"]) {
    box.write(`${version}/greet/SKILL.md`, `VERSION-${version}\n`);
  }
  const temp = path.join(box.root, "t");
  fs.mkdirSync(temp);
  const log = path.join(box.root, "seen.log");
  const search = box.write("search.mjs", SEARCH);
  const cases = scriptedCase(box, "solo", {
    before: [
      {
        call: {
          name: "Bash",
          input: { command: `node '${search}' '${temp}' '${log}'` },
          exec: true,
        },
      },
    ],
  });
  const ran = await box.cli(
    [
      ...["run", "--a", "old", "--b", "new", "--cases", cases],
      ...["--reps", "4", "--jobs", "4"],
      ...["--out", path.join(box.root, "results")],
    ],
    { TMPDIR: temp },
  );
  expect(ran.status, ran.stderr).toBe(0);
  const seen = fs.readFileSync(log, "utf8").trim().split("\n").sort();
  expect(seen).toEqual([
    ...Array.from({ length: 4 }, () => "VERSION-new"),
    ...Array.from({ length: 4 }, () => "VERSION-old"),
  ]);
});
