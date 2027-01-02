import path from "node:path";
import { expect, test } from "vitest";
import { loadCases } from "../../cases/cases.js";
import { EXAMPLE_AGENTS } from "../../testing/example-agents.js";
import { FAIL, PASS, REPLIES_FILE } from "../../testing/judged.js";
import { script } from "../../testing/plant.js";
import { scoreSubject } from "../../testing/runs.js";
import { sandbox } from "../../testing/sandbox.js";

const SKILLS = path.resolve(import.meta.dirname, "../../../examples/skills");
const DEMO = path.join(SKILLS, "demo/evals");
const SLOW = 120_000;

/**
 * Scores the example cases, each played by its own scripted agent.
 * @param how - Which of a case's two agents plays it.
 * @returns The score of each run, by case id.
 */
async function scoresOf(how: "good" | "bad") {
  const box = sandbox();
  const cases = loadCases(DEMO).flatMap(({ id, prompt, turns }) => {
    const first = turns?.[0];
    const sent = first && "prompt" in first ? first.prompt : prompt;
    const agents = EXAMPLE_AGENTS[id];
    return agents ? [{ id: `demo/${id}`, sent, steps: agents[how] }] : [];
  });
  expect(cases).toHaveLength(Object.keys(EXAMPLE_AGENTS).length);
  // A variant that appends to the prompt holds the prompt of its case, so the longest prompt is tried first.
  cases.sort((a, b) => b.sent.length - a.sent.length);
  for (const [at, { sent, steps }] of cases.entries()) {
    script(box, String(at).padStart(3, "0"), {
      match: { prompt: sent },
      turns: steps,
    });
  }
  box.write(
    REPLIES_FILE,
    Array.from({ length: 3 }, () => (how === "good" ? PASS : FAIL)),
  );
  const { stderr, records } = await scoreSubject(box, {
    subject: SKILLS,
    cases: DEMO,
    flags: ["--case", cases.map(({ id }) => id).join(","), "--jobs", "2"],
    env: {
      PATH: [
        box.env["PATH"],
        path.dirname(process.execPath),
        ...["/usr/local/bin", "/usr/bin", "/bin"],
      ].join(path.delimiter),
    },
  });
  expect(new Set(records.map(({ caseId }) => caseId)), stderr).toEqual(
    new Set(cases.map(({ id }) => id)),
  );
  return records.map(({ caseId, score, checks }) => ({
    caseId,
    score,
    missed: checks.filter((check) => check.score !== 1).map((one) => one.type),
  }));
}

test(
  "an agent that does the task of an example case scores 1 on it",
  async () => {
    const missed = (await scoresOf("good")).filter(({ score }) => score !== 1);
    expect(missed).toEqual([]);
  },
  SLOW,
);

test(
  "an agent that gets an example case wrong does not score 1 on it",
  async () => {
    const scores = await scoresOf("bad");
    expect(scores.filter(({ score }) => score === 1 || score === null)).toEqual(
      [],
    );
  },
  SLOW,
);
