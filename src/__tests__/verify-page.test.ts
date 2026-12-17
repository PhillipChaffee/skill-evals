import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { CAPABILITIES } from "../capabilities.js";
import { COMMANDS } from "../cli.js";
import { FLAGS } from "../flags/flags.js";
import { HARNESSES } from "../harnesses/index.js";
import { loadCases } from "../cases/cases.js";

const root = path.resolve(import.meta.dirname, "../..");
const page = fs.readFileSync(
  path.join(root, "docs/src/content/docs/agents/verify-on-your-machine.md"),
  "utf8",
);

test("the page is in the sidebar, after what was verified", () => {
  const config = fs.readFileSync(
    path.join(root, "docs/astro.config.mjs"),
    "utf8",
  );
  expect(config).toMatch(
    /"agents\/verified",\s+"agents\/verify-on-your-machine",/,
  );
});

test("the page has a row for every capability, and names every harness it asks you to run", () => {
  for (const capability of Object.keys(CAPABILITIES)) {
    expect(page, capability).toContain(`| \`${capability}\``);
  }
  for (const id of ["codex", "cursor", "opencode", "pi"]) {
    expect(HARNESSES.map((harness) => harness.id)).toContain(id);
    expect(page).toContain(id);
  }
});

test("every flag of every skill_evals command on the page is a flag that the command takes", () => {
  const commands = [
    ...page.matchAll(/skill_evals (\w+)((?:\\\n|[^\n])*)/g),
  ].map((found) => ({
    name: found[1] ?? "",
    flags: [...(found[2] ?? "").matchAll(/--([a-z-]+)/g)].map(
      (one) => one[1] ?? "",
    ),
  }));
  expect(commands.map((one) => one.name).sort()).toEqual(
    ["check", "score", "validate"].sort(),
  );
  for (const { name, flags } of commands) {
    const taken = COMMANDS[name]?.flags ?? [];
    for (const flag of flags) {
      expect(Object.keys(FLAGS), flag).toContain(flag);
      expect(taken, `${name} --${flag}`).toContain(flag);
    }
  }
});

test("the script, the three cases and the skill that the page names exist, and the cases load", () => {
  expect(fs.existsSync(path.join(root, "scripts/capture-streams.sh"))).toBe(
    true,
  );
  expect(
    fs.existsSync(path.join(root, "test/real/skills/greet/SKILL.md")),
  ).toBe(true);
  const cases = loadCases(path.join(root, "test/real/skills/greet/evals"));
  expect(cases.map((one) => one.id).sort()).toEqual([
    "file-output",
    "subagent",
    "trigger",
  ]);
  for (const id of cases.map((one) => one.id)) expect(page).toContain(id);
});
