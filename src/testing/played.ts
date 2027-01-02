import { expect } from "vitest";
import type { FakeScript } from "./plant.js";
import { plantCase, script, skillsFolder } from "./plant.js";
import { scoreSubject } from "./runs.js";
import { sandbox } from "./sandbox.js";

/** The steps of one turn of the scripted agent. */
export type Steps = FakeScript["turns"][number];

/**
 * Reads a file with the harness's read tool.
 * @param file - Its path.
 * @returns The step.
 */
export const read = (file: string) => ({
  call: { name: "Read", input: { file_path: file } },
});
/**
 * Runs nothing: states a shell call of a command.
 * @param command - What the shell would run.
 * @param output - What it printed. Default: nothing.
 * @returns The step.
 */
export const bash = (command: string, output = "") => ({
  call: { name: "Bash", input: { command }, output },
});
/**
 * Calls the skill tool, which answers with no error.
 * @param name - The skill it names.
 * @returns The step.
 */
export const skillCall = (name: string) => ({
  call: { name: "Skill", input: { skill: name } },
});
// The fake harness fills `$CONFIG_DIR` with the run's own skills directory parent, where the adapter places copies.
export const PLACED_FOO = "$CONFIG_DIR/skills/foo";
export const FIXTURE = "skills/foo/SKILL.md";

/**
 * Plays one scripted agent against a skills folder that holds `foo`, with a workspace fixture that looks like a skill.
 * @param steps - What the agent does.
 * @param checks - The checks of the case.
 * @param more - `subject` replaces the skills folder (`none` loads nothing); `init` replaces fields of the init event.
 * @param more.subject - The `--subject` value.
 * @param more.init - Fields of the init event.
 * @param more.initOmit - Init fields to leave out.
 * @returns The record of the run.
 */
export async function played(
  steps: Steps,
  checks: unknown[],
  more: {
    subject?: string;
    init?: Record<string, unknown>;
    initOmit?: "skills"[];
  } = {},
) {
  const box = sandbox();
  script(box, "run", {
    ...(more.init && { init: more.init }),
    ...(more.initOmit && { initOmit: more.initOmit }),
    turns: [[...steps, { final: "done" }]],
  });
  const mine = skillsFolder(box, "mine", { foo: "# foo\n" });
  box.write("mine/foo/references/bug-fix.md", "playbook\n");
  const cases = plantCase(box, checks);
  box.write("cases/evals/restate/workspace/skills/foo/SKILL.md", "a fixture\n");
  const ran = await scoreSubject(box, {
    subject: more.subject ?? mine,
    cases,
  });
  expect(ran.status, ran.stderr).toBe(0);
  const [record] = ran.records;
  if (!record) throw new Error("no record");
  return record;
}
