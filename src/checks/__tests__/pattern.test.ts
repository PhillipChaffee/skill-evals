import { afterEach, expect, test } from "vitest";
import { checkScore } from "../index.js";
import type { RuledCheck } from "../index.js";
import { OverBudget, budgeted, regex, setMatchBudget } from "../pattern.js";
import { bareOutcome } from "../../testing/outcome.js";

const LARGE = `${"a".repeat(70_000)}needle`;
// A pattern that takes seconds on LARGE: each start scans to the end and back.
const SLOW = ".*X.*Y";
// A pattern that takes hours on SENTENCE, which it does not match because of the full stop.
const ENDLESS = String.raw`^(\w+\s?)+$`;
const SENTENCE =
  "The quick brown fox jumps over the lazy dog and then runs away from here.";
// Takes longer than the main thread's share, and far less than the budget.
const HEAVY = ".*X.*Y|needle$";
const HEAVY_TEXT = `${"a".repeat(14_000)}needle`;
const SHORT_BUDGET_MS = 200;

afterEach(() => {
  setMatchBudget();
});

/**
 * Scores a check with its rule under `budgeted`, as a run does.
 * @param check - The check, with its weight added.
 * @param outcome - What the run left behind.
 * @returns The verdict.
 */
const run = (check: Omit<RuledCheck, "weight">, outcome = bareOutcome()) =>
  budgeted(() => checkScore({ ...check, weight: 1 }, outcome));

test("a pattern scores the same whether it ends at once or in the worker", async () => {
  const outcome = bareOutcome({ finalText: LARGE });
  expect(
    await run({ type: "output_matches", pattern: "needle$" }, outcome),
  ).toMatchObject({ score: 1 });
  expect(
    await run({ type: "output_lacks", pattern: "needle$" }, outcome),
  ).toMatchObject({ score: 0 });
  expect(
    await run({ type: "output_matches", pattern: "^b" }, outcome),
  ).toMatchObject({ score: 0 });
  const heavy = bareOutcome({ finalText: HEAVY_TEXT });
  expect(
    await run({ type: "output_matches", pattern: HEAVY }, heavy),
  ).toMatchObject({ score: 1 });
  expect(
    await run({ type: "output_lacks", pattern: HEAVY }, heavy),
  ).toMatchObject({ score: 0 });
});

test("a matcher counts the calls whose input a heavy pattern fits", async () => {
  const outcome = bareOutcome({
    toolCalls: [
      {
        name: "Write",
        kind: "write",
        input: { content: HEAVY_TEXT },
        index: 0,
      },
      { name: "Bash", kind: "shell", input: { command: "ls" }, index: 1 },
    ],
  });
  const verdict = await run(
    {
      type: "tool_called",
      inputMatches: HEAVY.replace("$", ""),
      min: 1,
      max: 1,
    },
    outcome,
  );
  expect(verdict).toMatchObject({ score: 1 });
});

test("a pattern over its budget throws OverBudget with the pattern and the size, on a short text and on a long one", async () => {
  setMatchBudget(SHORT_BUDGET_MS);
  for (const [pattern, finalText, size] of [
    [SLOW, LARGE, "69 KB"],
    [ENDLESS, SENTENCE, "73 bytes"],
  ] as const) {
    const started = Date.now();
    await expect(
      run({ type: "output_matches", pattern }, bareOutcome({ finalText })),
    ).rejects.toThrow(
      new OverBudget(
        `the pattern /${pattern}/ took longer than 0.2 s on ${size}`,
      ),
    );
    expect(Date.now() - started).toBeLessThan(SHORT_BUDGET_MS * 10);
  }
});

test("the budget is one for all the texts of a check, and a long pattern is cut in the message", async () => {
  setMatchBudget(SHORT_BUDGET_MS);
  const long = `${ENDLESS}|${"b".repeat(100)}`;
  const pattern = regex(long);
  await expect(
    budgeted(() => [`1 ${SENTENCE}`, `2 ${SENTENCE}`].map(pattern.test)),
  ).rejects.toThrow(
    new OverBudget(
      `the pattern ${`/${long}`.slice(0, 80)}... took longer than 0.2 s on 2 texts`,
    ),
  );
});

test("while an endless pattern runs, the event loop still turns", async () => {
  setMatchBudget(1000);
  let turns = 0;
  const ticking = setInterval(() => (turns += 1), 10);
  await expect(
    budgeted(() => regex(ENDLESS).test(SENTENCE)),
  ).rejects.toBeInstanceOf(OverBudget);
  clearInterval(ticking);
  expect(turns).toBeGreaterThan(20);
});

test("outside a rule a pattern has the same budget", () => {
  setMatchBudget(SHORT_BUDGET_MS);
  expect(regex("needle$").test(LARGE)).toBe(true);
  expect(() => regex(ENDLESS).test(SENTENCE)).toThrow(OverBudget);
});

test("a g or y flag carries no position from one text to the next", async () => {
  for (const flags of ["g", "y"]) {
    const pattern = regex("needle", flags);
    expect(["needle", "needle"].map(pattern.test)).toEqual([true, true]);
    expect(
      await budgeted(() => ["needle 1", "needle 2"].map(pattern.test)),
    ).toEqual([true, true]);
  }
});

test("a rule that throws on the first pass's false answer runs again with the worker's answer", async () => {
  let passes = 0;
  const answer = await budgeted(() => {
    passes += 1;
    if (!regex(HEAVY).test(HEAVY_TEXT)) throw new Error("no needle");
    return "found";
  });
  expect(answer).toBe("found");
  expect(passes).toBe(2);
  await expect(
    budgeted(() => {
      throw new Error("broken");
    }),
  ).rejects.toThrow("broken");
});

test("a pattern that fails in the worker rejects with the worker's error", async () => {
  // The backtracking stack of this pattern overflows on a long text, in the worker as it would here.
  const long = "a".repeat(5_000_000);
  await expect(budgeted(() => regex("(a|b)*c").test(long))).rejects.toThrow(
    "Maximum call stack size exceeded",
  );
});
