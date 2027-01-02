import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { plugin } from "../testing/plant.js";
import { sandbox } from "../testing/sandbox.js";
import type { Sandbox } from "../testing/sandbox.js";
import { SUMMARY, plantSuite } from "../testing/suite.js";

const ASK = { NEEDS_APPROVAL: "1" };
const REPS = "--reps";
const DRY = "--dry-run";
const BRAVO = "suite/evals/bravo/case.json";
const SMALL = ["--model", "small"];
const NO_DATA =
  "cost unknown: no earlier results for these cases with this model; set a limit with --max-cost <usd>";

/**
 * Makes two cases and a subject whose runs each report a cost of 25 cents.
 * @returns The sandbox, and a score of both cases with more flags.
 */
function priced(): {
  box: Sandbox;
  score: (
    args: string[],
    env?: Record<string, string>,
  ) => ReturnType<Sandbox["cli"]>;
} {
  const box = sandbox();
  const cases = plantSuite(box, ["alpha", "bravo"]);
  const kit = plugin(box, "kit", { costUsd: 0.25 });
  return {
    box,
    score: (args, env = {}) =>
      box.cli(["score", "--subject", kit, "--cases", cases, ...args], env),
  };
}

test("a score says its runs, harness, model and unknown cost before it asks, and --dry-run says the same", async () => {
  const { score } = priced();
  const args = [REPS, "3", ...SMALL];
  const refused = await score(args, ASK);
  expect(refused.status).toBe(2);
  const dry = await score([...args, DRY]);
  for (const line of [
    "6 agent runs on claude-code with the model small",
    NO_DATA,
  ]) {
    expect(refused.stderr).toContain(`skill-evals: ${line}\n`);
    expect(dry.stdout).toContain(`- ${line}\n`);
  }
  const one = await score([REPS, "1", "--case", "suite/alpha", DRY]);
  expect(one.stdout).toContain(
    "1 agent run on claude-code with its default model",
  );
});

test("the cost is estimated from earlier runs of the same case on the same model, and from no others", async () => {
  const { box, score } = priced();
  expect((await score([REPS, "1", ...SMALL])).status).toBe(0);
  const runs = path.join(box.env["SKILL_EVALS_STATE_DIR"] ?? "", "runs");
  // What a stopped command leaves, and a directory that is no run, are not read.
  fs.mkdirSync(path.join(runs, "2026-01-01T00-00-00-000Z-00000000"));
  fs.mkdirSync(path.join(runs, "notes"));
  const same = await score([REPS, "4", ...SMALL, DRY]);
  expect(same.stdout).toContain(
    "- estimated cost $2.00, by the median of earlier runs of the same cases; set a limit with --max-cost <usd>",
  );
  expect((await score(["--model", "large", DRY])).stdout).toContain(NO_DATA);
  box.write(BRAVO, {
    checks: [SUMMARY, { type: "output_matches", pattern: "x" }],
  });
  const half = await score([REPS, "4", "--max-cost", "3", ...SMALL, DRY]);
  expect(half.stdout).toContain(
    "- estimated cost $1.00 for 4 of them, and unknown for the rest, by the median of earlier runs of the same cases; no run starts after --max-cost 3",
  );
});

test("a case that names its own model, a continued command and a part that reports no cost are said", async () => {
  const { box, score } = priced();
  box.write(BRAVO, {
    model: "big",
    checks: [SUMMARY],
  });
  const out = path.join(box.root, "out");
  const first = await score([REPS, "1", ...SMALL, "--out", out]);
  expect(first.status, first.stderr).toBe(0);
  const more = await score([REPS, "2", ...SMALL, "--resume", out]);
  expect(more.stderr).toContain(
    "at most 4 agent runs on claude-code with the model small, and big for the cases that name it",
  );
  expect(more.stderr).toContain("estimated cost $1.00,");
  box.write(BRAVO, {
    checks: [SUMMARY, { type: "judge", rubric: "Fine?" }],
  });
  const judged = await score(["--judge-api", "anthropic", DRY], {
    ANTHROPIC_API_KEY: "x",
  });
  expect(judged.stdout).toContain(
    "cost unknown: the judge API reports none, so --max-cost cannot limit it; --max-duration <minutes> limits the time",
  );
});

test.each([
  ["cut off", "{"],
  ["null", "null"],
  ["a list", "[]"],
  ["with no meta", { schemaVersion: 1, records: [null], meta: null }],
  ["with a meta that says nothing", { meta: {} }],
  ["with a hash that is no table", { meta: { caseHashes: { x: 1 } } }],
])("earlier results that are %s do not stop a score", async (_what, body) => {
  const { box, score } = priced();
  expect((await score([REPS, "1", ...SMALL])).status).toBe(0);
  const runs = path.join(box.env["SKILL_EVALS_STATE_DIR"] ?? "", "runs");
  const [made = ""] = fs.readdirSync(runs);
  const whole = JSON.parse(
    fs.readFileSync(path.join(runs, made, "results.json"), "utf8"),
  ) as object;
  const broken = path.join(runs, made.replace(/[0-9a-f]{8}$/, "ffffffff"));
  fs.mkdirSync(broken);
  fs.writeFileSync(
    path.join(broken, "results.json"),
    typeof body === "string" ? body : JSON.stringify({ ...whole, ...body }),
  );
  const again = await score([REPS, "1", ...SMALL]);
  expect(again.status, again.stderr).toBe(0);
  // The whole one beside it still gives the estimate.
  expect(again.stderr).toContain("estimated cost $0.50, by the median");
});
