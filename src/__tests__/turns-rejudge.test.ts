import path from "node:path";
import { expect, test } from "vitest";
import { script } from "../testing/plant.js";
import { exec } from "../testing/runs.js";
import { onlyRecord, REJUDGED, resultsIn } from "../testing/rejudge.js";
import type { RunRecord } from "../run/run.js";
import { sandbox } from "../testing/sandbox.js";
import { installAsking } from "../testing/lacking.js";

const EDIT = {
  call: {
    name: "Edit",
    input: { file_path: "src/a.txt", old_string: "a", new_string: "b" },
    write: { path: "src/a.txt", content: "b\n" },
  },
};
const CASE_FILE = "cases/evals/talk/case.json";
const FIRST = "do talk, first\n";
const CHANGED = { type: "file_changed", path: "src" };

/**
 * Plants a two-turn case whose first turn edits a file and whose second runs a command, and scores it.
 * @param turns - The `turns` of the case file.
 * @returns The sandbox, the cases directory, and the output directory.
 */
async function scoredTurns(turns: unknown[]) {
  const box = sandbox();
  box.write("cases/evals/talk/one.md", FIRST);
  box.write("cases/evals/talk/two.md", "the follow-up\n");
  box.write("cases/evals/talk/workspace/src/a.txt", "a\n");
  box.write(CASE_FILE, {
    checks: [{ type: "tool_called", kind: "edit" }],
    turns,
  });
  script(box, "talk", {
    match: { prompt: "do talk" },
    turns: [
      [EDIT, { final: "edited" }],
      [exec("ls src"), { final: "ran" }],
    ],
  });
  const cases = path.join(box.root, "cases", "evals");
  const out = path.join(box.root, "results");
  const ran = await box.cli([
    ...["score", "--subject", "none", "--cases", cases, "--reps", "1"],
    ...["--out", out, "--keep-workspaces"],
  ]);
  expect(ran.status, ran.stderr).toBe(0);
  return { box, cases, out };
}

test("rejudge scores the checks of each turn again, from the stored slices and changes", async () => {
  const { box, cases, out } = await scoredTurns([
    { prompt: "one.md", checks: [CHANGED] },
    {
      prompt: "two.md",
      checks: [CHANGED, { type: "tool_called", kind: "edit" }],
    },
  ]);
  expect(onlyRecord(out).checks.map(({ score }) => score)).toEqual([
    1, 1, 0, 0,
  ]);
  // Turn 2's checks change; turn 1's stay as they were.
  box.write(CASE_FILE, {
    checks: [{ type: "tool_called", kind: "edit" }],
    turns: [
      { prompt: "one.md", checks: [CHANGED] },
      {
        prompt: "two.md",
        checks: [
          { type: "file_unchanged", path: "src" },
          { type: "tool_called", kind: "shell" },
        ],
      },
    ],
  });
  const ran = await box.cli(["rejudge", out, "--cases", cases]);
  expect(ran.status, ran.stderr).toBe(0);
  const again = onlyRecord(out, REJUDGED);
  expect(again.checks.map(({ score, turn }) => [score, turn])).toEqual([
    [1, undefined],
    [1, 1],
    [1, 2],
    [1, 2],
  ]);
  expect(again.userTurns).toHaveLength(2);
});

test("rejudge keeps a reply turn that was not asked out of the score, and reads the adapter's stop for input", async () => {
  installAsking();
  const box = sandbox();
  box.write("cases/evals/talk/one.md", FIRST);
  box.write("cases/evals/talk/answer.md", "use postgres\n");
  const file = {
    checks: [{ type: "ended_awaiting_user" }],
    turns: [
      { prompt: "one.md" },
      {
        reply: { whenAsked: "database", prompt: "answer.md" },
        checks: [{ type: "output_contains", text: "x" }],
      },
    ],
  };
  box.write(CASE_FILE, file);
  // The agent asked about something else than the reply answers, so the reply is not asked.
  script(box, "talk", {
    match: { prompt: "do talk" },
    turns: [
      [
        {
          call: {
            name: "AskUserQuestion",
            input: { questions: [{ question: "Which colour?" }] },
            denied: true,
          },
        },
      ],
    ],
  });
  const cases = path.join(box.root, "cases", "evals");
  const out = path.join(box.root, "results");
  const ran = await box.cli([
    ...["score", "--subject", "none", "--cases", cases, "--out", out],
  ]);
  expect(ran.status, ran.stderr).toBe(0);
  const first = onlyRecord(out);
  expect(first.askedUser).toBe(true);
  expect(first.userTurns?.[1]?.skipped).toBe("not asked");
  const again = await box.cli(["rejudge", out, "--cases", cases]);
  expect(again.status, again.stderr).toBe(0);
  const record = onlyRecord(out, REJUDGED);
  expect(
    record.checks.map(({ score, notScored }) => [score, notScored]),
  ).toEqual([
    [1, undefined],
    [null, true],
  ]);
  expect(record.score).toBe(1);
});

test("rejudge does not score the question checks of a run recorded before the question kind", async () => {
  installAsking();
  const box = sandbox();
  box.write("cases/evals/talk/prompt.md", "do talk\n");
  box.write(CASE_FILE, {
    checks: [
      { type: "ended_awaiting_user" },
      { type: "output_matches", pattern: "." },
    ],
  });
  script(box, "talk", {
    match: { prompt: "do talk" },
    turns: [[{ final: "done" }]],
  });
  const cases = path.join(box.root, "cases", "evals");
  const out = path.join(box.root, "results");
  await box.cli(["score", "--subject", "none", "--cases", cases, "--out", out]);
  const stored = resultsIn(out);
  const [first] = stored.records;
  const earlier = { ...(first as RunRecord), askedUser: undefined };
  box.write("results/results.json", { ...stored, records: [earlier] });
  const ran = await box.cli(["rejudge", out, "--cases", cases]);
  expect(ran.status, ran.stderr).toBe(0);
  expect(ran.stderr.match(/recorded before the question kind/g)).toHaveLength(
    1,
  );
  const [kept, other] = onlyRecord(out, REJUDGED).checks;
  expect(kept).toMatchObject({
    score: null,
    notScored: true,
    reason: "not re-scored: recorded before the question kind",
  });
  expect(other?.score).toBe(1);
});
