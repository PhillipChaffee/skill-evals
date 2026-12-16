import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { script } from "../../testing/plant.js";
import { sandbox, tableRow } from "../../testing/sandbox.js";

const content = new URL("../../../docs/src/content/docs/", import.meta.url);
const quickStart = fs.readFileSync(new URL("quick-start.md", content), "utf8");
const pipeline = fs.readFileSync(
  new URL("guides/mock-an-mcp-tool.md", content),
  "utf8",
);

/**
 * Reads an example exactly as a reader copies it.
 * @param page - The guide under test.
 * @param language - The label on the opening fence.
 * @param index - Which example of this language, starting at zero.
 * @returns The text between the fences.
 */
function example(page: string, language: string, index = 0): string {
  const block = page.split("```" + language + "\n")[index + 1];
  if (!block) throw new Error(`Missing ${language} example ${String(index)}`);
  return block.split("\n```")[0] ?? "";
}

/**
 * Reads the first score command, with line continuations and quoted case globs.
 * @param page - The guide under test.
 * @returns Arguments for the CLI.
 */
function command(page: string): string[] {
  const line = /^npx skill-evals (score [\s\S]+?)\n```/m.exec(page)?.[1];
  if (!line) throw new Error("Missing score command");
  return line.replaceAll("\\\n", " ").replaceAll("'", "").trim().split(/\s+/);
}

const greeting = example(quickStart, "text", 1);

test.each([
  [greeting, "1.00"],
  [`Here you go! ${greeting}`, "0.00"],
  [greeting.slice(0, -1), "0.00"],
])("the quick start scores %s as %s", async (answer, score) => {
  const box = sandbox();
  box.write("skills/greet/SKILL.md", example(quickStart, "markdown"));
  box.write(
    "skills/greet/evals/morning/prompt.md",
    example(quickStart, "text"),
  );
  box.write(
    "skills/greet/evals/morning/case.json",
    example(quickStart, "json"),
  );
  script(box, "greet", {
    match: { prompt: "Use the greet skill" },
    turns: [[{ final: answer }]],
  });
  const run = await box.cli(command(quickStart));
  expect(run.status, run.stderr).toBe(0);
  expect(tableRow(run.stdout, "greet/morning")).toContain(
    `${score} (1 of 1 runs)`,
  );
  const shown = await box.cli(["show", "results", "greet/morning"]);
  expect(shown.status, shown.stderr).toBe(0);
  expect(shown.stdout).toContain(
    `output_matches /^Good morning, and welcome to the day[.]$/: ${score}`,
  );
  const file = path.join(
    box.root,
    "results/claude-code/greet/morning/subject1.final.md",
  );
  expect(fs.readFileSync(file, "utf8").trim()).toBe(answer);
});

const skill = { call: { name: "Skill", input: { skill: "pipeline-status" } } };
const call = {
  call: {
    name: "mcp__gitlab-user__get_pipeline",
    input: { project_id: "42", pipeline_id: "9201" },
  },
};

test.each([
  { id: "poll", calls: [call], answer: "running", score: "0.25" },
  { id: "poll", calls: [call, call], answer: "Success.", score: "1.00" },
  { id: "failed", calls: [call], answer: "Failed.", score: "1.00" },
  { id: "failed", calls: [call], answer: "success", score: "0.67" },
])(
  "the pipeline guide scores $id with answer $answer as $score",
  async ({ id, calls, answer, score }) => {
    const box = sandbox();
    const path = `skills/pipeline-status/evals/${id}`;
    box.write("skills/pipeline-status/SKILL.md", example(pipeline, "markdown"));
    box.write(
      "skills/pipeline-status/evals/_shared/mcp/gitlab-user/get_pipeline.json",
      example(pipeline, "json"),
    );
    box.write(`${path}/prompt.md`, example(pipeline, "text", 1));
    box.write(
      `${path}/case.json`,
      example(pipeline, "json", id === "poll" ? 1 : 2),
    );
    script(box, "pipeline", {
      match: { prompt: "Use the pipeline-status skill" },
      turns: [[skill, ...calls, { final: answer }]],
    });
    const run = await box.cli(command(pipeline));
    expect(run.status, run.stderr).toBe(0);
    expect(tableRow(run.stdout, `pipeline-status/${id}`)).toContain(
      `${score} (1 of 1 runs)`,
    );
  },
);
