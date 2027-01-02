import fs from "node:fs";
import path from "node:path";
import type { AgentRef, ToolCall } from "./harnesses/shared.js";
import { skillNameArg } from "./harnesses/shared.js";
import { leaves, realDeepest } from "./paths.js";
import { globToRegExp, isGlob } from "./glob.js";
import { shellCommands } from "./shell-commands.js";
import { showsSkill, showsSome } from "./shown-text.js";

/**
 * How the agent got at a skill's text. A harness that puts a skill into the context itself would add `injected`; until
 * one does, a case that names it does not load, because no event could ever carry it.
 */
export type SkillVia = "skill_tool" | "file_read" | "shell_read";

/** Every `via`, in the order the docs list them; a check without `via` accepts them all. */
export const REAL_VIAS: readonly SkillVia[] = [
  "skill_tool",
  "file_read",
  "shell_read",
];

/** One call that gave the agent a skill, or a file of one. */
export interface SkillEvent {
  /** The skill's name, without any plugin prefix. */
  skill: string;
  via: SkillVia;
  /** The call's position in the run's list. */
  index: number;
  /**
   * True when the call gave the agent a skill of the loaded subject. False when the call failed, or named a skill that
   * is not the subject's, such as one the harness ships under the same name.
   */
  resolved: boolean;
  /** `load` is the skill itself; `file_read` is another file under its directory, named by `file`. */
  type: "load" | "file_read";
  /** For `file_read`: the file's path relative to the skill's directory, with `/`. */
  file?: string;
  /** The agent whose call produced the event; absent for a call with no agent, which is the main thread's. */
  agent?: AgentRef;
}

/** What the run loaded, as the rule needs it. */
export interface SkillSubject {
  /** Skill name to the directory of the skill in the per-run copy. */
  skillDirs: Record<string, string>;
  /** Skill name to the directory where the adapter placed a copy of it. */
  placed?: Record<string, string> | undefined;
  /** A plugin's own name: the only prefix under which the skill tool names the subject's skills. Absent: none. */
  pluginName?: string | null | undefined;
}

/** Where the run's paths start, and how to read a call. */
export interface SkillPaths {
  /** The run's throwaway home, for `~` and `$HOME`. */
  home: string;
  /** The harness's working directory, which a relative path is resolved against. */
  workspace: string;
  /** The adapter's `pathOf`: the file a read-kind call targets. */
  pathOf: (call: ToolCall) => string | null;
  /** The adapter's `skillOf`: the skill a skill-kind call names, prefix included. Absent: `skillNameArg`. */
  skillOf?: ((call: ToolCall) => string | null) | undefined;
  /**
   * The indices of calls reported as errors. Failed reads are skipped and failed skill-tool calls are unresolved. A
   * shell call is judged by its output, because its last command may fail after an earlier one printed the skill.
   */
  failed?: ReadonlySet<number> | undefined;
  /** What the calls returned, by index. A call that is not there counts by its command and by `failed`. */
  outputs?: ReadonlyMap<number, string> | undefined;
  /** The skills the harness listed at startup, prefix included; null or absent when it lists none. */
  listed?: readonly string[] | null | undefined;
}

/** One call of the 0.0.1 rule. */
export interface SkillLoad {
  skill: string;
  index: number;
  /** The agent whose call it was; absent for a call with no agent. */
  agent?: AgentRef;
}

const READERS = new Set(["cat", "head", "tail", "less", "bat", "nl", "awk"]);
const SKILL_FILE = "SKILL.md";
const LEGACY_FILE = /skills[\\/]+([\w-]+)[\\/]+skill\.md/gi;

/**
 * Tells whether a path is an existing regular file, which is all a read command reads.
 * @param target - A path.
 * @returns True for a file.
 */
function isFile(target: string): boolean {
  try {
    return fs.statSync(target).isFile();
  } catch {
    return false;
  }
}

/** A directory that holds one skill, with the skill's name. */
interface Root {
  skill: string;
  real: string;
}

/**
 * Lists the directories that hold the subject's skills: its per-run copy and the copies the adapter placed.
 * @param subject - What the run loaded.
 * @returns One root for each directory, with its real path.
 */
function rootsOf(subject: SkillSubject): Root[] {
  return [
    ...Object.entries(subject.skillDirs),
    ...Object.entries(subject.placed ?? {}),
  ].map(([skill, dir]) => ({ skill, real: realDeepest(path.resolve(dir)) }));
}

/** A file of a skill that a call reads. */
interface Read {
  skill: string;
  /** Its path below the skill's directory, with `/`. */
  relative: string;
  file: string;
}

/**
 * Tells which skill a file belongs to.
 * @param target - A path as the call gave it.
 * @param base - What a relative path is resolved against.
 * @param roots - The directories of the subject's skills.
 * @returns The skill, and the path of the file relative to its directory; null when the path is no existing file in
 *   one of them.
 */
function locate(target: string, base: string, roots: Root[]): Read | null {
  const real = realDeepest(path.resolve(base, target));
  if (!isFile(real)) return null;
  for (const { skill, real: root } of roots) {
    const relative = path.relative(root, real);
    if (relative && !leaves(relative)) {
      return {
        skill,
        relative: relative.split(path.sep).join("/"),
        file: real,
      };
    }
  }
  return null;
}

/**
 * Lists the files of the subject's skills that a shell's glob names.
 * @param glob - An operand of a command.
 * @param base - What a relative glob is resolved against.
 * @param roots - The directories of the subject's skills.
 * @returns The files that it matches; none when a `{` in it never closes.
 */
function expand(glob: string, base: string, roots: Root[]): Read[] {
  let matcher: RegExp;
  try {
    matcher = globToRegExp(realDeepest(path.resolve(base, glob)));
  } catch {
    return [];
  }
  return roots.flatMap(({ skill, real }) =>
    fs
      .readdirSync(real, { recursive: true, withFileTypes: true })
      .map((entry) => path.join(entry.parentPath, entry.name))
      .filter((file) => matcher.test(file) && isFile(file))
      .map((file) => ({
        skill,
        relative: path.relative(real, file).split(path.sep).join("/"),
        file,
      })),
  );
}

/**
 * Tells whether a `sed` command only prints, which is how it reads a file.
 * @param options - The words of the command that start with a dash.
 * @returns True with `-n` (alone or in a cluster such as `-ne`) and without `-i` or `--in-place`.
 */
function printsOnly(options: string[]): boolean {
  const short = (word: string, flag: string): boolean =>
    !word.startsWith("--") && new RegExp(`^-[A-Za-z]*${flag}`).test(word);
  const quiet = options.some(
    (word) => short(word, "n") || word === "--quiet" || word === "--silent",
  );
  const inPlace = options.some(
    (word) => short(word, "i") || word.startsWith("--in-place"),
  );
  return quiet && !inPlace;
}

/**
 * Tells whether a command prints the files it is given.
 * @param words - The words of one command of a shell call.
 * @returns True for `cat`, `head`, `tail`, `less`, `bat`, `nl`, `awk` and for `sed` that only prints.
 */
function isReader(words: string[]): boolean {
  const [first = "", ...operands] = words;
  const name = path.basename(first);
  return (
    READERS.has(name) ||
    (name === "sed" &&
      printsOnly(operands.filter((word) => word.startsWith("-"))))
  );
}

/**
 * Finds the skill files that the commands of a shell call read.
 * @param command - The text of a shell call.
 * @param paths - The run's home and workspace.
 * @param roots - The directories of the subject's skills.
 * @returns The files that its read commands name, or feed with `<`.
 */
const shellReads = (
  command: string,
  paths: SkillPaths,
  roots: Root[],
): Read[] =>
  shellCommands(command, { home: paths.home, cwd: paths.workspace })
    .filter(({ words }) => isReader(words))
    .flatMap(({ words, inputs, cwd }) =>
      [...words.slice(1), ...inputs].flatMap((target) => {
        const read = locate(target, cwd, roots);
        if (read === null && isGlob(target)) return expand(target, cwd, roots);
        return read ?? [];
      }),
    );

/**
 * Drops the repeats of a file, which a skill can have under two directories.
 * @param reads - The files that a call reads.
 * @returns The first read of each file of each skill.
 */
const distinct = (reads: Read[]): Read[] =>
  reads.filter(
    (one, at) =>
      reads.findIndex(
        (other) => other.skill === one.skill && other.relative === one.relative,
      ) === at,
  );

/**
 * Finds the skill files a call reads.
 * @param call - One tool call.
 * @param paths - How to read the call, and where its paths start.
 * @param roots - The directories of the subject's skills.
 * @returns The skill and relative path for each distinct file the call reads. A read-kind call reads the file `pathOf`
 *   gives; a shell-kind call reads the files its read commands name. Nothing else reads a file.
 */
function readsOf(call: ToolCall, paths: SkillPaths, roots: Root[]): Read[] {
  let found: Read[] = [];
  if (call.kind === "read") {
    const target = paths.pathOf(call);
    const read = target ? locate(target, paths.workspace, roots) : null;
    found = read ? [read] : [];
  } else if (call.kind === "shell") {
    const { command } = Object(call.input) as Record<string, unknown>;
    found =
      typeof command === "string" ? shellReads(command, paths, roots) : [];
  }
  return distinct(found);
}

/**
 * Reads a file of a skill as the run left it.
 * @param file - Its path.
 * @returns The text; null when it cannot be read.
 */
function textOf(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

/**
 * Keeps the files of a shell call whose text the agent got, as the output of the call shows.
 * @param reads - The files that its read commands name.
 * @param ended - How the call ended.
 * @param ended.output - What it printed; undefined when the harness does not say.
 * @param ended.failed - Whether it was reported as an error.
 * @param roots - The directories of the subject's skills.
 * @returns The named files of which the output shows a line, and each SKILL.md that the output holds although no read
 *   command names it, as after `find ... -exec cat`. A file with no line to look for, and every file of a call without
 *   an output, count when the call did not fail.
 */
function shownOf(
  reads: Read[],
  { output, failed }: { output: string | undefined; failed: boolean },
  roots: Root[],
): Read[] {
  if (output === undefined) return failed ? [] : reads;
  const named = reads.filter(
    ({ file }) => showsSome(output, textOf(file) ?? "") ?? !failed,
  );
  const more = roots
    .map(({ skill, real }) => ({
      skill,
      relative: SKILL_FILE,
      file: path.join(real, SKILL_FILE),
    }))
    .filter(({ file }) => showsSkill(output, textOf(file) ?? ""));
  return distinct([...named, ...more]);
}

/**
 * Tells whether a harness ships a skill under the same name as one of a plugin subject's. It then lists the plugin's as
 * `plugin:name` and its own as `name`, so a call of the bare name loads the harness's.
 * @param skill - A skill of the subject.
 * @param pluginName - The subject's plugin name.
 * @param listed - The skills the harness listed at startup.
 * @returns True when both names are listed.
 */
const shadowed = (
  skill: string,
  pluginName: string | null | undefined,
  listed: readonly string[],
): boolean =>
  listed.includes(skill) && listed.includes(`${String(pluginName)}:${skill}`);

/**
 * Finds every call that gave the agent a skill, or a file of one.
 * @param calls - Every tool call of a run.
 * @param subject - What the run loaded.
 * @param paths - The run's directories, and the adapter's way to read a path and a skill name from a call.
 * @returns The events in the order of the calls, each with the agent of its call. A skill-kind call that names a skill is a `skill_tool` load, with
 *   any `plugin:` prefix dropped from `skill`; it is resolved when the skill is the subject's, the name has no
 *   prefix or the subject's own plugin name as the prefix, a bare name is not one the harness ships too, and its tool
 *   result was not an error.
 *   A read-kind call not reported as an error produces a `file_read` event for an existing file in a skill directory of
 *   the subject, and a shell call a `shell_read` event for each such file that the agent got by `shownOf`: a `load` for
 *   the skill's `SKILL.md`, a `file_read` for any other file. Without an output, a read command (`cat`, `head`, `tail`,
 *   `less`, `bat`, `nl`, `awk`, `sed -n`) of a call that did not fail counts. A search, a listing, a few lines that a
 *   `grep` hit, a redirection target, and a path in the workspace are none.
 */
export function skillEvents(
  calls: ToolCall[],
  subject: SkillSubject,
  paths: SkillPaths,
): SkillEvent[] {
  const roots = rootsOf(subject);
  const own = new Set(roots.map(({ skill }) => skill));
  const skillOf = paths.skillOf ?? skillNameArg;
  return calls.flatMap((call, position): SkillEvent[] => {
    const index = call.index ?? position;
    const agent = call.agent === undefined ? {} : { agent: call.agent };
    if (call.kind === "skill") {
      const named = skillOf(call);
      if (!named) return [];
      const colon = named.lastIndexOf(":");
      const prefix = colon < 0 ? null : named.slice(0, colon);
      const skill = named.slice(colon + 1);
      const resolved =
        !paths.failed?.has(index) &&
        own.has(skill) &&
        (prefix === null
          ? !shadowed(skill, subject.pluginName, paths.listed ?? [])
          : prefix === subject.pluginName);
      return [
        { skill, via: "skill_tool", index, resolved, type: "load", ...agent },
      ];
    }
    const via = call.kind === "read" ? "file_read" : "shell_read";
    const named = readsOf(call, paths, roots);
    const failed = paths.failed?.has(index) ?? false;
    const output =
      call.kind === "shell" ? paths.outputs?.get(index) : undefined;
    return shownOf(named, { output, failed }, roots).map(
      ({ skill, relative }) =>
        relative === SKILL_FILE
          ? { skill, via, index, resolved: true, type: "load", ...agent }
          : {
              skill,
              via,
              index,
              resolved: true,
              type: "file_read",
              file: relative,
              ...agent,
            },
    );
  });
}

/**
 * Lists the skills of the subject that the agent loaded.
 * @param events - The run's skill events.
 * @returns The sorted, distinct names of the skills of the resolved `load` events.
 */
export const skillsLoaded = (events: SkillEvent[]): string[] =>
  [
    ...new Set(
      events
        .filter(({ type, resolved }) => type === "load" && resolved)
        .map(({ skill }) => skill),
    ),
  ].sort();

/**
 * Applies the 0.0.1 rule for "the agent loaded a skill", which `--lenient` keeps for one release.
 * @param toolCalls - Every tool call of a run.
 * @returns One load for each skill a call names: a call of the harness's skill tool that names it (any `plugin:` prefix
 *   dropped), and a call of any tool whose input mentions `skills/<name>/SKILL.md`, in any case. Its `index` is the
 *   call's own `index`, or its position when the call has none.
 */
export function legacySkillLoads(toolCalls: ToolCall[]): SkillLoad[] {
  return toolCalls.flatMap((call, position) => {
    const index = call.index ?? position;
    const names: string[] = [];
    const named = call.kind === "skill" ? skillNameArg(call) : null;
    if (named) names.push(named.slice(named.lastIndexOf(":") + 1));
    for (const match of JSON.stringify(call.input ?? null).matchAll(
      LEGACY_FILE,
    )) {
      names.push(String(match[1]));
    }
    return names.map((skill) => ({
      skill,
      index,
      ...(call.agent === undefined ? {} : { agent: call.agent }),
    }));
  });
}
