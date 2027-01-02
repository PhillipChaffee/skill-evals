import path from "node:path";
import { expect, test } from "vitest";
import { warningsOf } from "../diff/diff-warnings.js";
import { plantCase } from "../testing/plant.js";
import { record, results } from "../testing/diff.js";
import { sandbox } from "../testing/sandbox.js";
import { lines, parse, parseText } from "../testing/streams.js";

const CLAUDE = "claude-code";
const HAIKU = "claude-haiku-5-5";

/**
 * Writes the stream of a process that answered at once.
 * @param init - Such as the version that it states.
 * @param message - What its one assistant event carries.
 * @returns One event a line, with a result that cost 1.
 */
const streamOf = (init: object, message: object = {}): string =>
  lines(
    { type: "system", subtype: "init", session_id: "s", ...init },
    { type: "assistant", message: { id: "m", content: [], ...message } },
    { type: "result", subtype: "success", result: "x", total_cost_usd: 1 },
  );

test("a background subagent's second result adds its tokens and replaces the cost and the answer", () => {
  const parsed = parse(CLAUDE, "claude-code-background.stream.jsonl");
  expect(parsed.tokens).toEqual({ input: 38_108 + 19_813, output: 144 + 17 });
  expect(parsed.agentTokens?.["main"]).toEqual({ input: 38_108 + 19_813 });
  expect(parsed.costUsd).toBeCloseTo(0.003463, 6);
  expect(parsed.finalText).toContain("finished");
  expect(parsed.model).toBe(HAIKU);
});

test.each([
  ["2.1.358", true],
  ["2.1.277", true],
  ["2.1.276", false],
  ["2.0.300", false],
  [undefined, false],
])("the cost of version %s covers the session: %s", (version, whole) => {
  const parsed = parseText(CLAUDE, streamOf({ claude_code_version: version }));
  expect(parsed.costOfSession).toBe(whole);
});

test("the model is the one that answered, else the one that the session started with", () => {
  const modelOf = (...given: [object, object?]): unknown =>
    parseText(CLAUDE, streamOf(...given)).model;
  expect(modelOf({ model: HAIKU }, { model: "fallback" })).toBe("fallback");
  expect(modelOf({ model: HAIKU }, { model: "<synthetic>" })).toBe(HAIKU);
  expect(modelOf({})).toBeNull();
});

test("diff says when a harness ran on another model under the same name", () => {
  const ran = (model?: string | null) =>
    results([record([1], model === undefined ? {} : { model })]);
  expect(warningsOf(ran("m-1"), ran("m-2"))).toEqual([
    "h ran on another model: A m-1; B m-2",
  ]);
  expect(warningsOf(ran("m-1"), ran("m-1"))).toEqual([]);
  // Nothing to compare with in results that do not name the model.
  expect(warningsOf(ran(), ran("m-2"))).toEqual([]);
  expect(warningsOf(ran("m-1"), ran(null))).toEqual([]);
});

test("the report names the model that ran, and a resume that mixes two warns", async () => {
  const box = sandbox();
  plantCase(box, [{ type: "output_matches", pattern: "ok" }]);
  const play = (model: string): void => {
    box.write("fake/scripts/plain.json", {
      init: { model },
      turns: [[{ final: "ok" }]],
    });
  };
  const out = path.join(box.root, "out");
  const score = (reps: number, ...more: string[]) =>
    box.cli([
      ...["score", "--subject", "none", "--model", "haiku"],
      ...["--cases", path.join(box.root, "cases", "evals")],
      ...["--reps", String(reps), ...more],
    ]);
  play("m-1");
  const first = await score(1, "--out", out);
  expect(first.stdout).toContain("- Model: haiku (m-1)\n");
  expect(first.stderr).not.toContain("more than one model");
  play("m-2");
  const second = await score(2, "--resume", out);
  expect(second.stdout).toContain("- Model: haiku (m-1, m-2)\n");
  expect(second.stderr).toContain(
    "the runs of claude-code ran on more than one model: m-1, m-2",
  );
});
