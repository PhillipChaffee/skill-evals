import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { EXIT } from "../exit-codes.js";
import { decisionServer } from "../testing/decision-server.js";
import { API_KEY, PASS, apiCase } from "../testing/judged.js";
import type { Canned } from "../testing/judge-server.js";
import { failure, reply } from "../testing/judge-server.js";
import { plantCase, plugin } from "../testing/plant.js";
import { REJUDGED, onlyRecord } from "../testing/rejudge.js";
import { readResults, sandbox } from "../testing/sandbox.js";
import { startsOf } from "../testing/suite.js";

const JUDGED = { rubric: "It names the fix.", scale: "binary" };
const MODEL = "claude-opus-5-5";
const JUDGE_URL = "--judge-url";
const OWN_KEY = "SKILL_EVALS_JUDGE_API_KEY";
const NO_CREDIT = failure(
  400,
  "Your credit balance is too low to access the Anthropic API.",
  { type: "invalid_request_error" },
);
const passed = reply(PASS);
const threeReps = ["--reps", "3"];

test.each<[string, Canned, RegExp]>([
  [
    "a rejected key",
    failure(401, `invalid x-api-key ${API_KEY}`, {
      type: "authentication_error",
    }),
    /the judge cannot be used: the API rejects the key in ANTHROPIC_API_KEY: HTTP 401: invalid x-api-key \[redacted\]/,
  ],
  [
    "an unknown model",
    failure(404, `model: ${MODEL}`, { type: "not_found_error" }),
    /the judge cannot be used: the API does not know the model claude-opus-5-5/,
  ],
])(
  "%s stops the command before any agent run, and leaves the directory usable",
  async (_what, lookup, said) => {
    const { box, run, received } = await apiCase(JUDGED, [passed], { lookup });
    const { ran } = await run();
    expect(ran.status).toBe(EXIT.usage);
    expect(ran.stderr).toMatch(said);
    expect(ran.stderr).not.toContain(API_KEY);
    expect(fs.existsSync(box.started)).toBe(false);
    expect(received).toHaveLength(0);
    const again = await run();
    expect(again.ran.stderr).toMatch(said);
  },
);

test("a judge that cannot be reached stops the command before any agent run, and says why", async () => {
  const { box, run } = await apiCase(JUDGED, [passed]);
  const { ran } = await run([JUDGE_URL, "http://127.0.0.1:1"]);
  expect(ran.status).toBe(EXIT.usage);
  expect(ran.stderr).toMatch(/the judge cannot be used: .*fetch failed: \S+/);
  expect(fs.existsSync(box.started)).toBe(false);
});

test("a proxy that does not serve the models path is no reason to stop", async () => {
  const { run } = await apiCase(JUDGED, [passed], {
    lookup: { status: 404, body: `no such route: ${MODEL}` },
  });
  const { ran, check } = await run();
  expect(ran.status, ran.stderr).toBe(EXIT.ok);
  expect(check?.score).toBe(1);
});

test("no credit ends the command after the first run, which rejudge then scores without the agent", async () => {
  const { box, out, run, received } = await apiCase(JUDGED, [
    NO_CREDIT,
    passed,
  ]);
  const { ran } = await run(threeReps);
  expect(ran.status, ran.stderr).toBe(EXIT.invalid);
  expect(startsOf(box)).toBe(1);
  expect(received).toHaveLength(1);
  expect(ran.stderr).toMatch(
    /stopped after 1 of 3 runs, .*credit balance is too low.*skill-evals rejudge \S+.*--resume/,
  );
  expect(ran.stdout).toContain("## Stopped early");
  const results = readResults(out);
  expect(results.partial).toEqual({ reason: "rejected" });
  expect(results.notRun).toHaveLength(2);

  const cases = path.join(box.root, "cases", "evals");
  const again = await box.cli(
    ["rejudge", out, "--cases", cases, JUDGE_URL, urlOf(results)],
    { ANTHROPIC_API_KEY: API_KEY },
  );
  expect(again.stderr).toContain("score 1.00 (re-scored)");
  expect(onlyRecord(out, REJUDGED).score).toBe(1);
  expect(startsOf(box)).toBe(1);
});

const urlOf = (results: ReturnType<typeof readResults>): string =>
  String(results.meta.judge?.url);

test("a 400 about one prompt ends that vote only", async () => {
  const { run, received } = await apiCase(JUDGED, [
    failure(400, "prompt is too long: 1048577 tokens > 1000000 maximum", {
      type: "invalid_request_error",
    }),
    passed,
  ]);
  const { ran } = await run(threeReps);
  expect(received).toHaveLength(3);
  expect(ran.stdout).not.toContain("## Stopped early");
});

test("a rate limit is asked again up to four times, each after the wait the API names", async () => {
  const wait = 120;
  const limited = failure(429, "slow down", {
    type: "rate_limit_error",
    headers: { "retry-after-ms": String(wait) },
  });
  const { run, received } = await apiCase(JUDGED, [
    limited,
    limited,
    limited,
    limited,
    passed,
  ]);
  const began = Date.now();
  const { check } = await run();
  expect(check?.score).toBe(1);
  expect(received).toHaveLength(5);
  expect(Date.now() - began).toBeGreaterThanOrEqual(4 * wait);
});

test("a provider that says not to retry, or asks for too long a wait, is asked once or twice and no more", async () => {
  const told = await apiCase(JUDGED, [
    failure(429, "monthly limit", { headers: { "x-should-retry": "false" } }),
  ]);
  expect((await told.run()).check?.score).toBeNull();
  expect(told.received).toHaveLength(2);
  const long = await apiCase(JUDGED, [
    failure(429, "come back later", { headers: { "retry-after": "3600" } }),
  ]);
  expect((await long.run()).check?.reason).toContain("come back later");
  expect(long.received).toHaveLength(1);
});

test("a verdict of a fallback model names that model in the record, the cache and the report, with every token", async () => {
  const other = "claude-opus-4-8";
  const { run, out } = await apiCase(JUDGED, [
    {
      text: PASS,
      model: other,
      body: JSON.stringify({
        model: other,
        content: [{ type: "text", text: PASS }],
        stop_reason: "end_turn",
        usage: {
          input_tokens: 412,
          output_tokens: 264,
          iterations: [
            { type: "message", input_tokens: 535, output_tokens: 900 },
            { type: "fallback_message", input_tokens: 412, output_tokens: 264 },
          ],
        },
      }),
    },
  ]);
  const { ran, record, check } = await run();
  expect(check?.judgedBy).toEqual([other]);
  expect(record?.judge?.tokens).toEqual({ input: 947, output: 1164 });
  const cache = path.join(out, "judge-cache.jsonl");
  expect(fs.readFileSync(cache, "utf8")).toContain(`"model":"${other}"`);
  expect(ran.stdout).toContain(
    `1 checks judged by ${other}, when ${MODEL} was asked`,
  );
});

test("a verdict of the model that was asked, under its dated name too, needs no note", async () => {
  const { run } = await apiCase(JUDGED, [
    { text: PASS, model: `${MODEL}-20260101` },
  ]);
  expect((await run()).ran.stdout).not.toContain("Judged by another model");
});

test("the judge's own key variable wins over the one it shares with the agent", async () => {
  const { run, received } = await apiCase(JUDGED, [passed]);
  const { ran } = await run([], {
    [OWN_KEY]: "own-key",
    ANTHROPIC_API_KEY: API_KEY,
  });
  expect(ran.status, ran.stderr).toBe(EXIT.ok);
  expect(received[0]?.headers["x-api-key"]).toBe("own-key");
});

test("one line says that the agent bills a key when a subscription login is there too", async () => {
  const { box, run } = await apiCase(JUDGED, [passed]);
  const home = path.join(box.root, "user-home");
  box.write("user-home/.claude/.credentials.json", "{}");
  const shared = { HOME: home, ANTHROPIC_API_KEY: API_KEY };
  const lines = (text: string) =>
    text.split("\n").filter((line) => line.includes("are billed to"));
  const { ran } = await run([], shared);
  expect(lines(ran.stderr)).toEqual([
    expect.stringMatching(
      /claude-code runs are billed to ANTHROPIC_API_KEY, .*user-home\/\.claude\/\.credentials\.json.*SKILL_EVALS_JUDGE_API_KEY/,
    ),
  ]);
  const plan = await box.cli(
    [
      "plan",
      "--cases",
      path.join(box.root, "cases", "evals"),
      "--subject",
      path.join(box.root, "plugin-owned"),
    ],
    shared,
  );
  expect(lines(plan.stderr)).toHaveLength(1);
});

test("rejudge sends the key to a URL from the results only when it is told to", async () => {
  const { box, out, run, received } = await apiCase(JUDGED, [passed]);
  await run();
  const cases = plantCase(box, [
    { type: "judge", ...JUDGED, rubric: "Another rubric." },
  ]);
  const url = urlOf(readResults(out));
  const env = { ANTHROPIC_API_KEY: API_KEY };
  const refused = await box.cli(["rejudge", out, "--cases", cases], env);
  expect(refused.status).toBe(EXIT.usage);
  expect(refused.stderr).toContain(`pass --judge-url ${url}`);
  expect(received).toHaveLength(1);
  expect(fs.existsSync(path.join(out, REJUDGED))).toBe(false);
  const told = await box.cli(
    ["rejudge", out, "--cases", cases, JUDGE_URL, url],
    env,
  );
  expect(told.status, told.stderr).toBe(EXIT.ok);
  expect(received).toHaveLength(2);
  expect(told.stdout).toContain(`the anthropic API at ${new URL(url).host}`);
});

test("a decision model that rejects the key stops the command after the first run", async () => {
  const box = sandbox();
  const server = await decisionServer([{ status: 401, body: "bad key" }]);
  const owned = plugin(box, "plugin-owned", { answer: "It is fixed now." });
  const cases = plantCase(box, [
    { type: "decision", question: "Is it fixed?", expect: "yes" },
  ]);
  const out = path.join(box.root, "results");
  const ran = await box.cli(
    [
      ...["score", "--subject", owned, "--cases", cases, "--out", out],
      ...[...threeReps, "--decision-model", "decider"],
      ...["--decision-url", server.url],
    ],
    { BASETEN_API_KEY: "key" },
  );
  expect(ran.status, ran.stderr).toBe(EXIT.invalid);
  expect(server.received).toHaveLength(1);
  expect(startsOf(box)).toBe(1);
  expect(readResults(out).partial).toEqual({ reason: "rejected" });
});
