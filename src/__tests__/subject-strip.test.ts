import fs from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { EXIT } from "../exit-codes.js";
import { frontMatterValue, withoutFrontMatterKey } from "../front-matter.js";
import { stripClaudeCode } from "../harnesses/claude-code/strip.js";
import { plantCase } from "../testing/plant.js";
import { readResults, sandbox } from "../testing/sandbox.js";
import type { Sandbox } from "../testing/sandbox.js";

const agent = (name: string): string => `---\nname: ${name}\n---\nbody\n`;
const SPEAKS = { type: "output_matches", pattern: "ok" };
const PASSING = [[{ final: "ok" }]];
const MANIFEST = "kit/.claude-plugin/plugin.json";
const SCRIPT = "fake/scripts/plain.json";
const HOOKED = `---
name: beacon
hooks:
  PostToolUse:
  - matcher: "Bash"
    hooks:
      - type: command
        command: "echo hi"

allowed-tools: Bash
---
# Beacon
hooks: this line is text
`;

/**
 * Writes a plugin whose agents are not named after their files, one of them in a subfolder.
 * @param box - Where the plugin is written.
 * @returns The plugin's directory.
 */
function kitOf(box: Sandbox): string {
  box.write(MANIFEST, { name: "kit" });
  box.write("kit/agents/file-name.md", agent("real-name"));
  box.write("kit/agents/review/agent.md", agent('"critic" # quoted'));
  box.write("kit/agents/plain.md", "no front matter\n");
  box.write("kit/skills/code-review/SKILL.md", "# review\n");
  box.write("kit/skills/beacon/SKILL.md", HOOKED);
  return path.join(box.root, "kit");
}

/**
 * Runs one case on a plugin and on a variant of it, both reporting the same loaded agents and skills.
 * @param option - What the variant switches off.
 * @param script - What the fake harness plays.
 * @returns What the command did, and the variant's record.
 */
async function variant(option: string, script: Record<string, unknown> = {}) {
  const box = sandbox();
  const kit = kitOf(box);
  plantCase(box, [SPEAKS]);
  box.write(SCRIPT, {
    turns: PASSING,
    ...script,
  });
  const out = path.join(box.root, "out");
  const ran = await box.cli([
    ...["run", "--subjects", `full=${kit},less=${kit}:${option}`],
    ...["--cases", path.join(box.root, "cases", "evals")],
    ...["--reps", "1", "--out", out],
  ]);
  const results = fs.existsSync(path.join(out, "results.json"))
    ? readResults(out)
    : null;
  return {
    ran,
    less: results?.records.find((record) => record.subject === "less"),
  };
}

test.each([
  ["real-name", ["kit:real-name"]],
  ["critic", ["kit:review:critic"]],
  ["kit:review:*", ["kit:review:critic"]],
  ["plain", ["kit:plain"]],
])("agents=except:%s removes the agent of that name", (glob, removed) => {
  const kit = kitOf(sandbox());
  expect(stripClaudeCode(kit, { agents: { except: glob } }).agents).toEqual(
    removed,
  );
});

test("an agent that the manifest names by file goes from the manifest and the disk", () => {
  const box = sandbox();
  const kit = kitOf(box);
  box.write("kit/one/single.md", agent("lone"));
  box.write(MANIFEST, {
    name: "kit",
    agents: ["./one/single.md", "./agents/plain.md"],
  });
  const { agents } = stripClaudeCode(kit, { agents: { except: "lone" } });
  expect(agents).toEqual(["kit:lone"]);
  expect(fs.existsSync(path.join(kit, "one/single.md"))).toBe(false);
  expect(
    JSON.parse(
      fs.readFileSync(path.join(kit, ".claude-plugin/plugin.json"), "utf8"),
    ),
  ).toEqual({ name: "kit", agents: ["./agents/plain.md"] });
});

test("hooks=off takes the hooks out of a skill's front matter and leaves the rest", () => {
  const box = sandbox();
  const kit = kitOf(box);
  box.write("kit/hooks/hooks.json", {
    hooks: { SessionStart: [{ hooks: [{ type: "command", command: "x" }] }] },
  });
  // A manifest may name the standard file too.
  box.write(MANIFEST, {
    name: "kit",
    hooks: "./hooks/hooks.json",
  });
  expect(stripClaudeCode(kit, { hooks: "off" }).hooks).toEqual([
    "PostToolUse",
    "SessionStart",
  ]);
  expect(
    fs.readFileSync(path.join(kit, "skills/beacon/SKILL.md"), "utf8"),
  ).toBe(
    "---\nname: beacon\nallowed-tools: Bash\n---\n# Beacon\nhooks: this line is text\n",
  );
  expect(stripClaudeCode(kit, { hooks: "off" }).hooks).toEqual([]);
});

test("front matter is read only at the top of a file", () => {
  expect(frontMatterValue("text\n---\nname: a\n---\n", "name")).toBeNull();
  expect(frontMatterValue("---\nname:\n---\n", "name")).toBeNull();
  expect(frontMatterValue("---\r\n'name': a b # c\r\n---\r\n", "name")).toBe(
    "a b",
  );
  expect(withoutFrontMatterKey("hooks: x\n", "hooks")).toBeNull();
  expect(withoutFrontMatterKey("---\nhooks: {a: 1}\n---\nx", "hooks")).toEqual({
    left: "---\n\n---\nx",
    cut: "hooks: {a: 1}",
  });
});

test.each([
  ["skills=except:becon", "beacon, code-review"],
  ["agents=except:crtic", "kit:plain, kit:real-name, kit:review:critic"],
  ["agents=only:crtic", "kit:plain, kit:real-name, kit:review:critic"],
])("%s matches nothing, which is a usage error", async (option, names) => {
  const { ran, less } = await variant(option);
  expect(ran.status).toBe(EXIT.usage);
  expect(ran.stderr).toContain("matches no");
  expect(ran.stderr).toContain(names);
  expect(less).toBeUndefined();
});

test("a built-in with the name of a removed skill or agent does not invalidate the run", async () => {
  const init = { agents: ["critic"], skills: ["code-review", "kit:beacon"] };
  for (const option of ["skills=only:beacon", "agents=off"]) {
    const { ran, less } = await variant(option, { init });
    expect(ran.status, ran.stderr).toBe(EXIT.ok);
    expect(less?.strippedLoaded).toBeUndefined();
  }
  const { ran, less } = await variant("skills=only:beacon", {
    init: { skills: ["kit:beacon", "kit:code-review"] },
  });
  expect(ran.status).toBe(EXIT.invalid);
  expect(less?.strippedLoaded).toEqual(["kit:code-review"]);
});

test("a hook that runs under hooks=off invalidates the run", async () => {
  const hook = { hook: { event: "PostToolUse", command: "x", exit: 0 } };
  const { ran, less } = await variant("hooks=off", {
    turns: [[hook, { final: "ok" }]],
  });
  expect(ran.status).toBe(EXIT.invalid);
  expect(less?.strippedLoaded).toEqual(["a PostToolUse hook"]);
  // An organization's own hook, of an event that the kit has no hook for.
  const other = { hook: { event: "SessionStart", command: "x", exit: 0 } };
  const managed = await variant("hooks=off", {
    turns: [[other, { final: "ok" }]],
  });
  expect(managed.ran.status).toBe(EXIT.ok);
});

test("a nested agent of the plugin is the plugin's own under --isolated", async () => {
  const box = sandbox();
  const kit = kitOf(box);
  // The fake harness reports every plugin under the name "plugin".
  plantCase(box, [SPEAKS]);
  box.write(SCRIPT, {
    init: { agents: ["Plan", "plugin:review:critic", "other:plugin:critic"] },
    turns: PASSING,
  });
  const out = path.join(box.root, "out");
  await box.cli([
    ...["score", "--subject", kit, "--isolated", "--reps", "1"],
    ...["--cases", path.join(box.root, "cases", "evals"), "--out", out],
  ]);
  expect(readResults(out).records[0]?.unexpected).toEqual([
    "agent other:plugin:critic",
  ]);
});

test("a plugin's rules folder that nothing installs is warned about, unless the user has said what to do with it", async () => {
  const box = sandbox();
  const kit = kitOf(box);
  box.write("kit/rules/signoff.md", "Sign off.\n");
  plantCase(box, [SPEAKS]);
  box.write(SCRIPT, { turns: PASSING });
  const warned = async (subject: string): Promise<boolean> => {
    const ran = await box.cli([
      ...["score", "--subject", subject, "--reps", "1"],
      ...["--cases", path.join(box.root, "cases", "evals")],
    ]);
    expect(ran.status, ran.stderr).toBe(EXIT.ok);
    return ran.stderr.includes("its rules/ folder is not installed");
  };
  expect(await warned(kit)).toBe(true);
  expect(await warned(`${kit}:rules=off`)).toBe(false);
  expect(await warned(`${kit}:rules=on`)).toBe(false);
  box.write("skill-evals.config.json", { rules: "rules" });
  expect(await warned(kit)).toBe(false);
});
