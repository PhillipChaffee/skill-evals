import fs from "node:fs";
import path from "node:path";
import { frontMatterValue, withoutFrontMatterKey } from "../../front-matter.js";
import { isWithin } from "../../paths.js";
import { UsageError } from "../../scope.js";
import { matches } from "../../subject/subject-options.js";
import type {
  Provided,
  Stripped,
  SubjectOptions,
} from "../../subject/subject-options.js";
import { walkTree } from "../../walk.js";

type Json = Record<string, unknown>;

const INDENT = 2;

// The files that can carry a hooks key: the plugin manifest and the project settings of Claude Code.
const MANIFEST = ".claude-plugin/plugin.json";
const SETTINGS = [".claude/settings.json", ".claude/settings.local.json"];
const AGENT_DIRS = ["agents", ".claude/agents"];

/**
 * Reads a JSON object file of the export.
 * @param file - The path of a manifest or settings file, which may not exist.
 * @returns The object; null when the file does not exist.
 * @throws {UsageError} When the file is not a JSON object, which would hide what it configures.
 */
function readObject(file: string): Json | null {
  if (!fs.existsSync(file)) return null;
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed)
    ) {
      return parsed as Json;
    }
  } catch {
    // Reported below.
  }
  throw new UsageError(
    `${file} is not a JSON object, so its hooks and agents cannot be removed`,
  );
}

/**
 * Lists the paths that a manifest key names.
 * @param value - A string, a list of strings, or anything else.
 * @returns The strings.
 */
const pathsOf = (value: unknown): string[] =>
  [value].flat().filter((each): each is string => typeof each === "string");

/**
 * Resolves a path that a manifest names to a path inside the export.
 * @param root - The export.
 * @param named - The path as the manifest writes it.
 * @returns The absolute path; null when it leaves the export.
 */
function insideRoot(root: string, named: string): string | null {
  const base = path.resolve(root);
  const file = path.resolve(base, named);
  return isWithin(base, file) ? file : null;
}

/**
 * Removes the hooks that skills, commands and agents declare in their front matter, which Claude Code runs like any
 * other (https://code.claude.com/docs/en/hooks#hooks-in-skills-and-agents).
 * @param root - The export.
 * @param keep - True to change no file.
 * @returns The text of the hooks, one for each file that declares any.
 */
function removeDeclaredHooks(root: string, keep: boolean): string[] {
  const removed: string[] = [];
  walkTree(root, {
    visit: ({ file, dirent }) => {
      if (!dirent.isFile() || !/\.md$/i.test(file)) return undefined;
      const parted = withoutFrontMatterKey(
        fs.readFileSync(file, "utf8"),
        "hooks",
      );
      if (parted === null) return undefined;
      removed.push(parted.cut);
      if (!keep) fs.writeFileSync(file, parted.left);
      return undefined;
    },
  });
  return removed;
}

/**
 * Removes the hook configuration: `hooks/hooks.json`, the files that the manifest's `hooks` names, and the `hooks`
 * key of the manifest, of the settings files, and of the front matter of Markdown files.
 * @param root - The export.
 * @param keep - True to change no file, for a caller that only asks which hooks there are.
 * @returns The events that it named, such as `PreToolUse`, sorted.
 */
function removeHooks(root: string, keep = false): string[] {
  const { removed, files } = removeHookKeys(root, keep);
  for (const file of files) {
    if (!fs.existsSync(file)) continue;
    removed.push(fs.readFileSync(file, "utf8"));
    if (!keep) fs.rmSync(file);
  }
  removed.push(...removeDeclaredHooks(root, keep));
  // Every event is a key in capitals, which no other key of a hook is.
  const events = removed.flatMap((text) =>
    [...text.matchAll(/\b([A-Z][A-Za-z]+)["']?\s*:/g)].map(([, name]) =>
      String(name),
    ),
  );
  return [...new Set(events)].sort();
}

/**
 * Removes the `hooks` key of the manifest and of the settings files.
 * @param root - The export.
 * @param keep - True to change no file.
 * @returns The text of each key, and the hook files that remain to be read: `hooks/hooks.json` and those that the
 *   manifest names.
 */
function removeHookKeys(
  root: string,
  keep: boolean,
): { removed: string[]; files: Set<string> } {
  const removed: string[] = [];
  const files = new Set([path.resolve(root, "hooks/hooks.json")]);
  for (const name of [MANIFEST, ...SETTINGS]) {
    const file = path.join(root, name);
    const object = readObject(file);
    if (object === null || !("hooks" in object)) continue;
    removed.push(JSON.stringify(object["hooks"]));
    if (name === MANIFEST) {
      for (const named of pathsOf(object["hooks"])) {
        const other = insideRoot(root, named);
        if (other !== null) files.add(other);
      }
    }
    if (keep) continue;
    delete object["hooks"];
    fs.writeFileSync(file, `${JSON.stringify(object, null, INDENT)}\n`);
  }
  return { removed, files };
}

/**
 * Tells whether a path that a manifest names is a real directory inside the export. A link is not followed.
 * @param root - The export.
 * @param named - The path as the manifest writes it.
 * @returns True for a directory; false for a file, a link, a missing path, or a path outside the export.
 */
function isDirectory(root: string, named: string): boolean {
  const file = insideRoot(root, named);
  return (
    file !== null && fs.existsSync(file) && fs.lstatSync(file).isDirectory()
  );
}

/**
 * Lists the directories that the manifest names under a key, as paths relative to the export.
 * @param root - The export.
 * @param manifest - The parsed manifest; null for none.
 * @param key - `agents` or `skills`.
 * @returns The named paths that are real directories inside the export; a link is not followed, and a file is no directory.
 */
function namedDirs(root: string, manifest: Json | null, key: string): string[] {
  return pathsOf(manifest?.[key])
    .filter((named) => isDirectory(root, named))
    .map((named) => path.posix.normalize(named.replaceAll("\\", "/")));
}

/** An agent definition or a skill of the export, and how the glob of an option may name it. */
interface Entry {
  file: string;
  /** The name that Claude Code lists it by. */
  listed: string;
  names: string[];
}

/**
 * Lists the entries of directories. A link is listed as itself and never followed.
 * @param root - The export.
 * @param dirs - The directories to walk, relative to the export; a missing one is skipped.
 * @param only - What is an entry: `file` for agents' Markdown files and links, `dir` for skill directories and links.
 * @returns Each entry's path, and the folders between the walked directory and it.
 */
function entriesOf(
  root: string,
  dirs: string[],
  only: "file" | "dir",
): { file: string; under: string[] }[] {
  const found = new Map<string, string[]>();
  for (const dir of dirs) {
    const from = path.join(root, dir);
    if (!fs.existsSync(from)) continue;
    walkTree(root, {
      from: dir,
      visit: ({ file, dirent }) => {
        const own =
          only === "dir"
            ? dirent.isDirectory()
            : dirent.isFile() && file.endsWith(".md");
        // A skill's own folders are not skills, so only the top of a skill directory is an entry.
        const inside = only === "file" && dirent.isDirectory();
        if (!(dirent.isSymbolicLink() || own))
          return inside ? undefined : false;
        const folder = path.relative(from, path.dirname(file));
        found.set(file, folder === "" ? [] : folder.split(path.sep));
        return false;
      },
    });
  }
  return [...found].map(([file, under]) => ({ file, under }));
}

/**
 * Names an agent the way Claude Code does: by the `name` of its front matter, else its file's name, after the plugin's
 * name and the folders it lies in (https://code.claude.com/docs/en/sub-agents#choose-the-subagent-scope).
 * @param plugin - The plugin's name; undefined for a manifest without one.
 * @param file - The definition.
 * @param under - The folders between the agents directory and the file; none for a file that the manifest names.
 * @returns The agent, which a glob may name by its own name or by the one listed.
 */
function agentAt(plugin: unknown, file: string, under: string[]): Entry {
  const readable = fs.existsSync(file) && fs.statSync(file).isFile();
  const name =
    (readable && frontMatterValue(fs.readFileSync(file, "utf8"), "name")) ||
    path.basename(file, ".md");
  const scope = typeof plugin === "string" ? [plugin] : [];
  const listed = [...scope, ...under, name].join(":");
  return { file, listed, names: [name, listed] };
}

/**
 * Removes the agents that an option switches off.
 * @param agents - The `agents` option.
 * @param found - Every agent of the export.
 * @returns The agents that go.
 * @throws {UsageError} When the option's glob matches no agent, which would leave the subject as it is, or empty.
 */
function goingOf(
  agents: NonNullable<SubjectOptions["agents"]>,
  found: Entry[],
): Entry[] {
  if (agents === "off") return found;
  const [mode, glob] =
    "except" in agents ? ["except", agents.except] : ["only", agents.only];
  const named = new Set(
    found.filter(({ names }) => names.some((name) => matches(glob, name))),
  );
  if (named.size === 0) {
    throw new UsageError(
      `agents=${mode}:${glob} matches no agent; the subject has ${
        found
          .map(({ listed }) => listed)
          .sort()
          .join(", ") || "none"
      }`,
    );
  }
  return found.filter((one) => named.has(one) === (mode === "except"));
}

/**
 * Lists the agent definitions of an export: the Markdown files and links of `agents/`, `.claude/agents/` and every
 * directory that the manifest names, and the files that it names.
 * @param root - The export.
 * @param manifest - The parsed manifest; null for none.
 * @returns Every agent.
 */
function agentsIn(root: string, manifest: Json | null): Entry[] {
  const plugin = manifest?.["name"];
  const byFile = new Map<string, Entry>();
  for (const { file, under } of entriesOf(
    root,
    [...AGENT_DIRS, ...namedDirs(root, manifest, "agents")],
    "file",
  )) {
    byFile.set(file, agentAt(plugin, file, under));
  }
  for (const named of pathsOf(manifest?.["agents"])) {
    if (isDirectory(root, named)) continue;
    const file = path.resolve(root, named);
    byFile.set(file, agentAt(plugin, file, []));
  }
  return [...byFile.values()];
}

/**
 * Removes the agent definitions that `agentsIn` lists, and the manifest's entries for them.
 * @param root - The export.
 * @param agents - The `agents` option.
 * @returns The names of the agents that were removed, as Claude Code lists them.
 * @throws {UsageError} When the option's glob matches no agent.
 */
function removeAgents(
  root: string,
  agents: NonNullable<SubjectOptions["agents"]>,
): string[] {
  const manifestFile = path.join(root, MANIFEST);
  const manifest = readObject(manifestFile);
  const entries = pathsOf(manifest?.["agents"]);
  const going = goingOf(agents, agentsIn(root, manifest));
  const gone = new Set(going.map(({ file }) => file));
  for (const file of gone) {
    if (isWithin(path.resolve(root), file)) fs.rmSync(file, { force: true });
  }
  if (manifest !== null && "agents" in manifest) {
    const left = entries.filter(
      (named) => !gone.has(path.resolve(root, named)),
    );
    if (left.length === 0) delete manifest["agents"];
    else manifest["agents"] = left;
    fs.writeFileSync(
      manifestFile,
      `${JSON.stringify(manifest, null, INDENT)}\n`,
    );
  }
  return going.map(({ listed }) => listed);
}

/**
 * Removes the skill directories and links that a `skills` option does not keep from the directories that the manifest
 * names, which the generic skill filter does not look in.
 * @param root - The export.
 * @param skills - The `skills` option.
 * @returns The names of the skills that were removed.
 */
function removeSkillLinks(
  root: string,
  skills: NonNullable<SubjectOptions["skills"]>,
): string[] {
  const manifest = readObject(path.join(root, MANIFEST));
  const dirs = ["skills", ...namedDirs(root, manifest, "skills")];
  const going = entriesOf(root, dirs, "dir").filter(
    ({ file }) =>
      matches(skills.glob, path.basename(file)) !== (skills.mode === "only"),
  );
  for (const { file } of going) fs.rmSync(file, { recursive: true });
  return going.map(({ file }) => path.basename(file));
}

/**
 * Removes what the options of a subject spec switch off from a Claude Code export: hook configuration, agent
 * definitions, and skill links that the generic skill filter cannot see.
 * @param root - The export, which is a copy; the source is never touched.
 * @param options - The options of the subject spec.
 * @returns The names of the agents and skills that were removed.
 * @throws {UsageError} When a manifest or settings file that holds hooks or agents is not a JSON object.
 */
export function stripClaudeCode(
  root: string,
  options: SubjectOptions,
): Stripped {
  return {
    ...(options.hooks !== undefined && { hooks: removeHooks(root) }),
    agents:
      options.agents === undefined ? [] : removeAgents(root, options.agents),
    skills:
      options.skills === undefined
        ? []
        : removeSkillLinks(root, options.skills),
  };
}

/**
 * Lists the agents and the hooks that an export gives Claude Code. It changes nothing.
 * @param root - The export, after the options of the subject spec were applied.
 * @returns The names of the agents, as Claude Code lists them, and the events that the hooks are for.
 * @throws {UsageError} When a manifest or settings file that holds them is not a JSON object.
 */
export const providedByClaudeCode = (root: string): Provided => ({
  agents: agentsIn(root, readObject(path.join(root, MANIFEST)))
    .map(({ listed }) => listed)
    .sort(),
  hooks: removeHooks(root, true),
});
