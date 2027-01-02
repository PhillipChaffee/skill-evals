import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { resultsIn, scoredWith } from "../testing/rejudge.js";

test("a grader directory that is a link to a shared one scores a run, and a rejudge of it", async () => {
  const check = {
    type: "command",
    run: '/bin/cat "$SKILL_EVALS_GRADER_DIR/answer.txt"',
    stdoutMatches: "^held out",
  };
  const scored = await scoredWith([check], {
    plant: (box) => {
      box.write("cases/evals/_shared/grader/answer.txt", "held out\n");
      fs.symlinkSync(
        "../_shared/grader",
        path.join(box.root, "cases/evals/restate/grader"),
      );
    },
  });
  const [record] = resultsIn(scored.out).records;
  expect(record?.error).toBeNull();
  expect(record?.score).toBe(1);

  const again = await scored.rejudge();
  expect(again.status, again.stderr).toBe(0);
  const [rejudged] = resultsIn(scored.out, "results.rejudged.json").records;
  expect(rejudged?.score).toBe(1);
});
