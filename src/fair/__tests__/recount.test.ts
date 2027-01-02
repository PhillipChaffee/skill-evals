import { expect, test } from "vitest";
import type { Case } from "../../cases/cases.js";
import { recounted } from "../../run/recount.js";
import type { RunRecord } from "../../run/run-plan.js";

const NONE = { label: "a", spec: "none", kind: "none", skills: [] };
const KIT = { label: "b", spec: "kit", kind: "skills", skills: ["bro"] };
const SIDES = [NONE, KIT];
const LACKS = "A (none) does not have the skill bro";

/**
 * Counts again a run of the side without the skill, as an earlier version stored it: the skill was not loaded, and the
 * other check passed.
 * @param sides - The subjects that are compared now.
 * @param more - Fields of the record to replace.
 * @returns The record that `recounted` makes.
 */
function counted(sides: object[], more: object): RunRecord {
  const record = {
    subject: "a",
    score: 0.5,
    error: null,
    subjectLoaded: null,
    isolated: false,
    reportMissing: false,
    unexpected: [],
    judgeProblem: null,
    checks: [
      { type: "skill_loaded", skill: "bro", weight: 1, score: 0 },
      { type: "output_contains", text: "hi", weight: 1, score: 1 },
    ],
    ...more,
  };
  const caseDef = { workspaceDir: null, homeDir: null, fixtureDirs: [] };
  return recounted(
    record as unknown as RunRecord,
    caseDef as unknown as Case,
    sides as Parameters<typeof recounted>[2],
  );
}

test("a stored run is scored on the checks that count in this comparison, and back again", () => {
  const fair = counted(SIDES, {});
  expect(fair.score).toBe(1);
  expect(fair.checks[0]?.notCounted).toBe(LACKS);
  expect(fair.checks[0]?.score).toBe(0);
  const alone = counted([NONE], fair);
  expect(alone.score).toBe(0.5);
  expect(alone.checks[0]).not.toHaveProperty("notCounted");
});

test("a run that could not meet a precondition of the skill becomes valid, and one with an error stays invalid", () => {
  const preconditions = [
    { type: "skill_available", skill: "bro", weight: 1, score: 0 },
  ];
  const fair = counted(SIDES, { score: null, preconditions });
  expect(fair.preconditions?.[0]?.notCounted).toBe(LACKS);
  expect(fair.score).toBe(1);
  const failed = counted(SIDES, { score: null, preconditions, error: "crash" });
  expect(failed.score).toBeNull();
});
