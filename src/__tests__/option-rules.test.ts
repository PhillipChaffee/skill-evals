import { expect, test } from "vitest";
import { EXIT } from "../exit-codes.js";
import { sandbox } from "../testing/sandbox.js";
import { plantSuite } from "../testing/suite.js";

const COUNT = "must be a positive integer";
const NO_HARNESS = 'unknown harness "nope"';
const SHARE = "must be a number from 0 to 1";

// Each value has the type its key asks for, and no run could use it.
const REFUSED: [string, unknown, string][] = [
  ["harness", "nope", NO_HARNESS],
  ["harness", "pi,nope", NO_HARNESS],
  ["reps", 0, COUNT],
  ["jobs", -1, COUNT],
  ["retries", 1.5, "must be a non-negative integer"],
  ["maxCost", -5, "must be a positive number of US dollars"],
  ["maxDuration", 0, "must be a positive number of minutes"],
  ["judgeHarness", "nope", NO_HARNESS],
  ["judgeApi", "nope", 'must be "anthropic"'],
  ["judgeUrl", "not a url", "is not a URL"],
  ["judgeTimeout", 0, "must be a positive integer of seconds"],
  ["decisionUrl", "not a url", "is not a URL"],
  ["decisionTimeout", 0.5, "must be a positive integer of seconds"],
  ["minScore", 7, SHARE],
  ["minDelta", -2, "must be a number from -1 to 1"],
  ["seed", 0, "must be a positive integer up to 4294967295"],
  ["maxInvalid", 2, SHARE],
  ["maxJudgedWeightShare", 2, SHARE],
  ["report", ["pdf"], 'not "pdf"'],
  ["historyMode", "nope", "must be one of native, preamble"],
  ["env", ["A=B"], 'cannot name "A=B"'],
  ["subjectExclude", [""], "has an empty glob"],
  ["sandboxExpose", ["tmp"], "needs absolute paths"],
  ["blindingWords", ["Two words"], "needs lowercase words"],
  ["noise", "gone.json", "cannot read the noise file"],
];

test.each(REFUSED)(
  "validate reports the config value %s: %j, which a run refuses",
  async (key, value, message) => {
    const box = sandbox();
    const cases = plantSuite(box, ["hello"]);
    box.write("skill-evals.config.json", { cases, [key]: value });
    const ran = await box.cli(["validate", "--subject", "none"]);
    expect(ran.status, ran.stdout).toBe(EXIT.usage);
    const said = `${ran.stdout}${ran.stderr}`;
    expect(said).toContain(`"${key}"`);
    expect(said).toContain(message);
  },
);

test("the command line is held to the same rules, under the name of the option", async () => {
  const box = sandbox();
  const cases = plantSuite(box, ["hello"]);
  const score = (...flags: string[]) =>
    box.cli(["score", "--subject", "none", "--cases", cases, ...flags]);
  const mode = await score("--history-mode", "nope");
  expect(mode.status).toBe(EXIT.usage);
  expect(mode.stderr).toContain("historyMode must be one of native, preamble");
  const harness = await score("--judge-harness", "nope");
  expect(harness.status).toBe(EXIT.usage);
  expect(harness.stderr).toContain('unknown harness "nope"; known: ');
});
