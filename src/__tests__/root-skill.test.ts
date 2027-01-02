import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { EXIT } from "../exit-codes.js";
import { gitRepo, readResults, sandbox } from "../testing/sandbox.js";

test.each([true, false])(
  "a folder that is itself a skill lists, scores and grows its own cases, in a git repository: %s",
  async (inGit) => {
    const box = sandbox();
    const at = path.join(box.root, "work/greet");
    box.write("work/greet/SKILL.md", "say hello\n");
    box.write("work/greet/evals/morning/prompt.md", "say hello\n");
    box.write("work/greet/evals/morning/case.json", {
      checks: [{ type: "file_exists", path: "out/summary.txt" }],
    });
    if (inGit) gitRepo(at);
    const listed = await box.cli(["list"], {}, at);
    expect(listed.stdout).toContain("greet/morning");
    const out = path.join(box.root, "results");
    const scored = await box.cli(
      ["score", "--reps", "1", "--out", out],
      {},
      at,
    );
    expect(scored.status, scored.stderr).toBe(EXIT.ok);
    const { subjects, records } = readResults(out);
    expect(subjects[0]?.skills).toEqual(["greet"]);
    expect(records.map(({ caseId }) => caseId)).toEqual(["greet/morning"]);
    const made = await box.cli(
      ["init", "evening", "--kind", "outcome"],
      {},
      at,
    );
    expect(made.status, made.stderr).toBe(EXIT.ok);
    expect(fs.existsSync(path.join(at, "evals/evening/case.json"))).toBe(true);
  },
);
