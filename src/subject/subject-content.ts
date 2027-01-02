import fs from "node:fs";
import path from "node:path";
import { isWithin } from "../paths.js";
import { UsageError } from "../scope.js";
import { isCache, isJunk } from "./subject-files.js";
import { findSkills, hasSkillFile } from "./subject-skills.js";

/** A subject that is no plugin and holds no skill. */
export class NoSkillsError extends UsageError {}

/** What a directory holds, as far as a harness is concerned. */
export interface Content {
  kind: "plugin" | "skills";
  dir: string;
  skills: string[];
  /** Skill name to its directory in `dir`. */
  skillDirs: Record<string, string>;
  /** A plugin's own name from its manifest; null for a folder of skills. */
  pluginName: string | null;
}

const PLUGIN_MARKERS = [
  ".claude-plugin/plugin.json",
  ".cursor-plugin/plugin.json",
  ".codex-plugin/plugin.json",
  "plugin.json",
  ".opencode/plugins",
];

/**
 * Tells whether a directory carries any harness's plugin packaging.
 * @param dir - The directory to look in.
 * @returns True for a plugin manifest of Claude Code, Cursor, Codex, or OpenCode, or a package.json with a `pi` key.
 */
function isPlugin(dir: string): boolean {
  if (PLUGIN_MARKERS.some((marker) => fs.existsSync(path.join(dir, marker)))) {
    return true;
  }
  try {
    const manifest: unknown = JSON.parse(
      fs.readFileSync(path.join(dir, "package.json"), "utf8"),
    );
    return (
      typeof manifest === "object" && manifest !== null && "pi" in manifest
    );
  } catch {
    return false;
  }
}

/**
 * Reads a plugin's own name, which prefixes its skills in a harness's skill tool (`<name>:<skill>`).
 * @param dir - The plugin directory.
 * @returns The `name` of the first manifest that has one; null when the directory is no plugin or no manifest names it.
 */
function pluginNameOf(dir: string): string | null {
  const manifests = [
    ...PLUGIN_MARKERS.filter((marker) => marker.endsWith("plugin.json")),
    "package.json",
  ];
  for (const manifest of manifests) {
    try {
      const { name } = JSON.parse(
        fs.readFileSync(path.join(dir, manifest), "utf8"),
      ) as { name?: unknown };
      if (typeof name === "string" && name !== "") return name;
    } catch {
      // No such manifest, or not JSON: the next one may name the plugin.
    }
  }
  return null;
}

/**
 * Reads what an export holds: its skills, and whether it is a plugin.
 * @param root - The export.
 * @param named - Where it came from.
 * @param named.source - The source directory; a skill's path is told as it is there.
 * @param named.flag - How the user named the subject.
 * @param named.ownName - The skill name of the export's own SKILL.md, the project folder's name.
 * @param named.spec - What the user named, for the message.
 * @param named.caseSkills - The skills with cases inside the subject, relative to it.
 * @param named.leftOut - What was passed over, for the message when that is where the skills are.
 * @returns The kind, the skills with their directories in the source, and the plugin's own name.
 * @throws {UsageError} For a folder that is no plugin and holds no skill.
 */
export function contentOf(
  root: string,
  named: {
    source: string;
    flag: string;
    ownName: string;
    spec: string;
    caseSkills: readonly string[];
    leftOut?: readonly string[];
  },
): Content {
  const { source, ownName, caseSkills } = named;
  const found = findSkills(root, { ownName, shown: source, caseSkills });
  const skillDirs = Object.fromEntries(
    Object.entries(found).map(([name, dir]) => [
      name,
      path.join(source, path.relative(root, dir)),
    ]),
  );
  const kind = isPlugin(root) ? "plugin" : "skills";
  if (kind === "skills" && Object.keys(skillDirs).length === 0) {
    const ignored = named.leftOut?.find(
      (one) =>
        ["skills", "SKILL.md"].includes(path.basename(one)) ||
        hasSkillFile(path.join(source, one)),
    );
    throw new NoSkillsError(
      `${named.flag}: no skills found in ${named.spec}; it needs its own SKILL.md, <name>/SKILL.md, skills/<name>/SKILL.md, a skill with cases in a folder named skills, or a plugin manifest${ignored === undefined ? "" : `; git ignores ${ignored}: name it in the config key "subjectInclude"`}`,
    );
  }
  return {
    kind,
    dir: source,
    skills: Object.keys(skillDirs),
    skillDirs,
    pluginName: kind === "plugin" ? pluginNameOf(root) : null,
  };
}

const MOST_NAMED = 5;

/**
 * Says what a skill of the subject, or the plugin, will miss in every run, so that nothing is left out in silence.
 * @param subject - The kind of subject, its directory and its skills.
 * @param flag - How the user named the subject.
 * @param leftOut - What was passed over.
 */
export function warnLeftOut(
  subject: Content,
  flag: string,
  leftOut: readonly string[],
): void {
  const root = subject.dir;
  const skills = Object.values(subject.skillDirs);
  const missed = leftOut.filter((one) => {
    if (isCache(one)) return false;
    const file = path.join(root, one);
    return (
      hasSkillFile(file) ||
      skills.some((skill) => skill !== root && isWithin(skill, file)) ||
      // Dependencies at the top of a plugin or a one-skill repository serve its development, not its users.
      ((subject.kind === "plugin" || skills.includes(root)) &&
        !isJunk(root, one))
    );
  });
  if (missed.length === 0) return;
  const more = missed.length - MOST_NAMED;
  console.error(
    `skill-evals: warning: ${flag}: no run gets ${missed.slice(0, MOST_NAMED).join(", ")}${more > 0 ? ` and ${String(more)} more` : ""}: git ignores it, or it holds dependencies or secrets; if the skill needs it, name it in the config key "subjectInclude", else in "subjectExclude"`,
  );
}
