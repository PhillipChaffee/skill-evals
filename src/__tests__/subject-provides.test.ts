import path from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { sandbox } from "../testing/sandbox.js";
import type { Sandbox } from "../testing/sandbox.js";
import { resolved, ruggedKit } from "../testing/variants.js";

/**
 * Resolves a subject and lists what the harness takes from it besides skills.
 * @param box - The sandbox.
 * @param spec - The subject as typed.
 * @returns Its agents and hook events.
 */
function provided(box: Sandbox, spec: string) {
  const subject = resolved(box, spec);
  onTestFinished(() => {
    subject.dispose();
  });
  return { agents: subject.agents, hooks: subject.hooks };
}

test("a plugin directory says which agents and hooks it gives Claude Code, and its options take them away", () => {
  const box = sandbox();
  const kit = ruggedKit(box);
  expect(provided(box, kit)).toEqual({
    agents: ["kit:helper", "kit:reviewer"],
    hooks: ["PreToolUse", "SessionStart", "Stop"],
  });
  expect(provided(box, `${kit}:hooks=off,agents=off`)).toEqual({
    agents: [],
    hooks: [],
  });
});

test("a folder of skills gives neither, and no subject says nothing", () => {
  const box = sandbox();
  box.write("mine/greet/SKILL.md", "# greet\n");
  expect(provided(box, path.join(box.root, "mine"))).toEqual({
    agents: [],
    hooks: [],
  });
  expect(provided(box, "none")).toEqual({
    agents: undefined,
    hooks: undefined,
  });
});
