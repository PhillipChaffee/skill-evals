import path from "node:path";
import { expect, test } from "vitest";
import { EXIT } from "../exit-codes.js";
import { plugin, script } from "../testing/plant.js";
import { readResults, sandbox } from "../testing/sandbox.js";
import { startsOf } from "../testing/suite.js";

const TURN_COST = 2;

test("a run whose second turn dies counts what its first one cost toward --max-cost and in the totals", async () => {
  const box = sandbox();
  plugin(box, "kit", {});
  box.write("cases/evals/a/one.md", "one\n");
  box.write("cases/evals/a/two.md", "two\n");
  box.write("cases/evals/a/case.json", {
    turns: [{ prompt: "one.md" }, { prompt: "two.md" }],
    checks: [{ type: "output_matches", pattern: "pong" }],
  });
  script(box, "run", {
    costUsd: TURN_COST,
    turns: [[{ final: "pong" }], [{ crash: "out of memory" }]],
  });
  const out = path.join(box.root, "out");
  const ran = await box.cli([
    ...["score", "--subject", path.join(box.root, "kit"), "--out", out],
    ...["--cases", path.join(box.root, "cases/evals"), "--retries", "0"],
    ...["--reps", "4", "--jobs", "1", "--max-cost", "3"],
  ]);
  expect(ran.status, ran.stderr).toBe(EXIT.partial);
  const results = readResults(out);
  // Two runs of two turns each: the second one reaches the limit.
  expect(startsOf(box)).toBe(4);
  expect(results.records).toHaveLength(2);
  expect(results.records[0]).toMatchObject({
    costUsd: null,
    costAtLeastUsd: TURN_COST,
  });
  expect(ran.stderr).toContain("\u2265$4.00");
  expect(ran.stderr).toContain("2 costs were not reported");
});
