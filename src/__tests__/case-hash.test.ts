import path from "node:path";
import { expect, test } from "vitest";
import { loadCases } from "../cases/cases.js";
import { caseHash, runKey } from "../run/run-key.js";
import type { RunPlan } from "../run/run-plan.js";
import { sandbox } from "../testing/sandbox.js";

// Pinned so that a change to what the hashes cover is deliberate: `diff` and `--resume` match results by these values.
// The run key holds the package version, so it is pinned again at each release.
const PINNED_CASE_HASH =
  "5edc22f9a89f5538415b09744528f0c32f49bb8ed9cf0de66dbb02c8112977a4";
const PINNED_RUN_KEY =
  "8f6530455ff59ee6893f12cb9e00e76243d32364de6d1e049c61ebabeaaeb693";

test("a single-prompt case keeps a pinned case hash and run key", () => {
  const box = sandbox();
  box.write("cases/solo/prompt.md", "say hello\n");
  box.write("cases/solo/workspace/a.txt", "a\n");
  box.write("cases/solo/case.json", {
    checks: [{ type: "output_contains", text: "hello" }],
    tags: ["one"],
  });
  const [caseDef] = loadCases(path.join(box.root, "cases"));
  if (!caseDef) throw new Error("no case");
  const plan = {
    caseDef,
    subject: { revision: "rev-1" },
    harness: { id: "claude-code" },
    bin: "/nonexistent/claude",
    rep: 1,
    judge: { harness: { id: "claude-code" }, bin: "/nonexistent/claude" },
  } as unknown as RunPlan;
  expect(caseHash(caseDef)).toBe(PINNED_CASE_HASH);
  expect(runKey(plan)).toBe(PINNED_RUN_KEY);
});
