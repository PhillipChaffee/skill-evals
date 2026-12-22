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

test("the verification commands only use flags each command takes", () => {
  const commands = [
    ...page.matchAll(/(?:skill_evals|"\$bin") (\w+)((?:\\\n|[^\n])*)/g),
  ].map((found) => ({
    name: found[1] ?? "",
    flags: [...(found[2] ?? "").matchAll(/--([a-z-]+)/g)].map(
      (one) => one[1] ?? "",
    ),
  }));
  expect([...new Set(commands.map((one) => one.name))].sort()).toEqual([
    "check",
    "list",
    "run",
    "score",
    "validate",
  ]);
  for (const { name, flags } of commands) {
    const taken = COMMANDS[name]?.flags ?? [];
    for (const flag of flags) {
      expect(Object.keys(FLAGS), flag).toContain(flag);
      expect(taken, `${name} --${flag}`).toContain(flag);
    }
  }
});

test("the documented capture script and case IDs match the checkout", () => {
  expect(fs.existsSync(path.join(root, "scripts/capture-streams.sh"))).toBe(
    true,
  );
  expect(
    fs.existsSync(path.join(root, "test/real/skills/greet/SKILL.md")),
  ).toBe(true);
  const cases = loadCases(
    path.join(root, "test/real/skills/greet/evals"),
    "**",
    { prefix: "greet" },
  );
  expect(cases.map((one) => one.id).sort()).toEqual([
    "greet/file-output",
    "greet/subagent",
    "greet/trigger",
  ]);
  const controls = loadCases(
    path.join(root, "test/cursor/kit/issue-title/evals"),
    "**",
    { prefix: "issue-title" },
  );
  for (const { id } of [...cases, ...controls])
    expect(page).toContain(`\`${id}\``);
  expect(page).not.toContain("cursor-agent");
});
