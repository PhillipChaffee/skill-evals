import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { EXIT } from "../exit-codes.js";
import { script } from "../testing/plant.js";
import { scoreSubject } from "../testing/runs.js";
import { GET_ISSUE, plantLookup } from "../testing/mcp.js";
import { sandbox } from "../testing/sandbox.js";

const serverIs = (status: string) => ({
  mcp_servers: [{ name: "tracker", status }],
});

/**
 * Scores a case of two turns with a mock server.
 * @param second - The state that the second turn's process reports of the server; the first reports `connected`.
 * @returns The command's result.
 */
function twoTurns(second: string) {
  const box = sandbox();
  const cases = plantLookup(box);
  fs.renameSync(
    path.join(cases, "lookup/prompt.md"),
    path.join(cases, "lookup/first.md"),
  );
  box.write("cases/evals/lookup/second.md", "look up again\n");
  box.write("cases/evals/lookup/case.json", {
    mcp: ["./mcp/tracker"],
    mcpResponses: { "tracker.get_issue": [{ text: "one" }, { text: "two" }] },
    turns: [{ prompt: "first.md" }, { prompt: "second.md" }],
    checks: [{ type: "output_contains", text: "done" }],
  });
  const turn = [GET_ISSUE, { final: "done" }];
  script(box, "lookup", {
    match: { prompt: "look up" },
    inits: [serverIs("connected"), serverIs(second)],
    turns: [turn, turn],
  });
  return scoreSubject(box, { subject: "none", cases });
}

test("a mock server that fails in a later turn makes the run invalid", async () => {
  const failed = await twoTurns("failed");
  expect(failed.status, failed.stderr).toBe(EXIT.invalid);
  expect(failed.records[0]?.mcpProblems).toEqual([
    "the mock server tracker is failed, not connected",
  ]);
  expect(failed.records[0]?.score).toBeNull();

  const fine = await twoTurns("connected");
  expect(fine.records[0]?.mcpProblems).toBeUndefined();
  expect(fine.records[0]?.score).toBe(1);
});
