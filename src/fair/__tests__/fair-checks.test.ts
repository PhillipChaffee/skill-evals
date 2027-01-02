import path from "node:path";
import { expect, test } from "vitest";
import { loadCases } from "../../cases/cases.js";
import { allChecks } from "../../cases/case-checks.js";
import type { CheckResult } from "../../run/run-plan.js";
import { sandbox } from "../../testing/sandbox.js";
import { nothingToCompare } from "../fair-cases.js";
import type { Side } from "../fair-checks.js";
import { fairCase } from "../fair-checks.js";

const NONE: Side = { label: "a", spec: "none", kind: "none", skills: [] };
const KIT: Side = {
  label: "b",
  spec: "./kit",
  kind: "plugin",
  skills: ["greet"],
  agents: ["kit:reviewer"],
  hooks: ["SessionStart"],
};
const GREET = "A (none) does not have the skill greet";
const ANY_SKILL = "A (none) does not have a skill";
const AGENT = "A (none) does not have the agent reviewer";
const ANSWER = { type: "output_contains", text: "hello" };

/**
 * Loads a case of one file, as a command does.
 * @param keys - What its `case.json` holds.
 * @param files - More files of the case, from path to text.
 * @returns The case.
 */
function loaded(
  keys: Record<string, unknown>,
  files: Record<string, string> = {},
) {
  const box = sandbox();
  box.write("kit/SKILL.md", "# kit\n");
  const dir = "kit/evals/one";
  if (!("turns" in keys)) box.write(`${dir}/prompt.md`, "Say hello.\n");
  box.write(`${dir}/case.json`, keys);
  for (const [file, text] of Object.entries(files))
    box.write(`${dir}/${file}`, text);
  const [found] = loadCases(path.join(box.root, "kit", "evals"));
  if (found === undefined) throw new Error("no case");
  return found;
}

/**
 * Finds why each check of a case does not count.
 * @param keys - The case, or its checks.
 * @param sides - The subjects. Default: none and the kit.
 * @param files - More files of the case.
 * @returns The reason of each check, or null for one that counts.
 */
function whyOf(
  keys: Record<string, unknown> | unknown[],
  sides: Side[] = [NONE, KIT],
  files: Record<string, string> = {},
): (string | null)[] {
  const caseDef = loaded(Array.isArray(keys) ? { checks: keys } : keys, files);
  return allChecks(fairCase(caseDef, sides, "a")).map(
    (check) => (check as Partial<CheckResult>).notCounted ?? null,
  );
}

test.each([
  ["skill_loaded", { type: "skill_loaded", skill: "greet" }, GREET],
  ["skill_not_loaded", { type: "skill_not_loaded", skill: "greet" }, GREET],
  ["skill_available", { type: "skill_available", skill: "greet" }, GREET],
  [
    "skill_not_available",
    { type: "skill_not_available", skill: "greet" },
    GREET,
  ],
  [
    "skill_file_read",
    { type: "skill_file_read", skill: "greet", path: "a.md" },
    GREET,
  ],
  [
    "anyOf",
    { type: "skill_loaded", anyOf: ["greet", "wave"] },
    "A (none) does not have any of the skills greet, wave",
  ],
  ["a skill call", { type: "tool_called", kind: "skill" }, ANY_SKILL],
  [
    "a skill call by name",
    { type: "tool_not_called", name: "^Skill$" },
    ANY_SKILL,
  ],
  [
    "a skill call in an order",
    { type: "tool_order", sequence: [{ kind: "skill" }, { kind: "edit" }] },
    ANY_SKILL,
  ],
  ["agent_dispatched", { type: "agent_dispatched", agent: "reviewer" }, AGENT],
  [
    "a dispatching call",
    { type: "tool_called", dispatches: "kit:reviewer" },
    "A (none) does not have the agent kit:reviewer",
  ],
  [
    "a call of an agent",
    { type: "tool_called", kind: "read", by: { agent: "reviewer" } },
    AGENT,
  ],
  [
    "context_injected",
    { type: "context_injected", pattern: "x" },
    "A (none) does not have a hook",
  ],
  [
    "hook_fired with an event",
    { type: "hook_fired", event: "SessionStart" },
    "A (none) does not have a SessionStart hook",
  ],
  [
    "subject_unchanged",
    { type: "subject_unchanged" },
    "A (none) does not have files of its own that a run could change",
  ],
])("%s does not count against no skill", (_what, check, why) => {
  expect(whyOf([check, ANSWER])).toEqual([why, null]);
});

test.each([
  ["an answer", ANSWER],
  ["a file", { type: "file_exists", path: "out.txt" }],
  ["an edit", { type: "tool_called", kind: "edit" }],
  ["a skill no side has", { type: "skill_loaded", skill: "gret" }],
  [
    "a skill call that is ignored",
    {
      type: "first_tool",
      matches: { kind: "edit" },
      ignoring: [{ kind: "skill" }],
    },
  ],
  [
    "a load of something else",
    { type: "skill_loaded", skill: "greet", resolved: false },
  ],
  [
    "an agent the harness ships",
    { type: "agent_dispatched", agent: "Explore" },
  ],
  ["a hook no side has", { type: "hook_fired", event: "Stop" }],
])("%s counts", (_what, check) => {
  expect(whyOf([check, ANSWER])).toEqual([null, null]);
});

test("nothing is left out for one subject, or between two that have the skill", () => {
  const checks = [{ type: "skill_loaded", skill: "greet" }, ANSWER];
  expect(whyOf(checks, [NONE])).toEqual([null, null]);
  expect(whyOf(checks, [{ ...KIT, label: "a" }, KIT])).toEqual([null, null]);
});

test("hooks=off leaves the hook checks out, and a case that brings its own hooks keeps them", () => {
  const off: Side = { ...KIT, label: "a", options: "hooks=off", hooks: [] };
  const checks = [{ type: "context_injected", pattern: "x" }, ANSWER];
  expect(whyOf(checks, [off, KIT])).toEqual([
    "A (./kit:hooks=off) does not have a hook",
    null,
  ]);
  const settings = {
    "workspace/.claude/settings.json": '{"hooks": {"Stop": []}}',
  };
  expect(whyOf(checks, [NONE, KIT], settings)).toEqual([null, null]);
});

test("an earlier result that does not say which hooks and agents a subject has is read by its kind", () => {
  const earlier = { ...KIT };
  delete earlier.agents;
  delete earlier.hooks;
  const checks = [
    { type: "context_injected", pattern: "x" },
    { type: "agent_dispatched", agent: "reviewer" },
  ];
  expect(whyOf(checks, [NONE, earlier])).toEqual([
    "A (none) does not have a hook",
    null,
  ]);
});

test("with three subjects a check counts for none of them when one cannot be held to it", () => {
  const full: Side = { ...KIT, label: "full" };
  const lean: Side = { ...KIT, label: "lean", options: "hooks=off" };
  const none: Side = { ...NONE, label: "none" };
  const caseDef = loaded({
    checks: [{ type: "skill_loaded", skill: "greet" }],
  });
  expect(nothingToCompare(caseDef, [full, lean])).toBeNull();
  expect(nothingToCompare(caseDef, [full, lean, none])).toBe(
    "nothing to compare: NONE does not have the skill greet. To compare the others on this case, leave none out of --subjects",
  );
  expect(nothingToCompare(caseDef, [NONE, KIT])).toBe(
    `nothing to compare: ${GREET}. To measure this case on one subject, use \`skill-evals score\``,
  );
});

test("the checks of a turn are left out like those of the case", () => {
  const turns = [
    { prompt: "one.md", checks: [{ type: "skill_loaded", skill: "greet" }] },
    { prompt: "two.md", checks: [ANSWER] },
  ];
  expect(
    whyOf({ turns }, [NONE, KIT], { "one.md": "one\n", "two.md": "two\n" }),
  ).toEqual([GREET, null]);
});

test("the case itself is not changed", () => {
  const caseDef = loaded({
    checks: [{ type: "skill_loaded", skill: "greet" }],
  });
  const before = JSON.stringify(caseDef);
  fairCase(caseDef, [NONE, KIT], "a");
  expect(JSON.stringify(caseDef)).toBe(before);
});
