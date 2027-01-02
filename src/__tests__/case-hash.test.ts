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
  "31b6e663370136930d461ef4b609a665f9b727ad9909cd89119a406755f13ad6";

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
