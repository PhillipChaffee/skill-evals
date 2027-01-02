import fs from "node:fs";
import path from "node:path";
import { plantSkill, type Sandbox } from "./sandbox.js";

/** What a fake plugin tells the fake harness to do, through its `behavior.json`. */
export interface Behavior {
  /** What the run reports as its cost. */
  costUsd?: number;
  /** A skill of the plugin that the agent loads on every run. */
  skill?: string;
  /** Makes the harness report some other plugin directory as loaded. */
  ghost?: boolean;
  /** The agent's final text, in place of its report of what it saw. */
  answer?: string;
  /** Lists the plugin's `agents/*.md` as the agents of the harness's init event. */
  reportAgents?: boolean;
}

/**
 * Writes a plugin directory for the fake harness.
 * @param box - Where to write it.
 * @param name - The folder name, which the plugin's `out/summary.txt` repeats.
 * @param behavior - What the agent does when the plugin is loaded.
 * @returns The plugin directory.
 */
export function plugin(box: Sandbox, name: string, behavior: Behavior): string {
  box.write(`${name}/.claude-plugin/plugin.json`, { name });
  box.write(`${name}/behavior.json`, { name, ...behavior });
  if (behavior.skill)
    plantSkill(path.join(box.root, name, "skills", behavior.skill));
  return path.join(box.root, name);
}

/**
 * Writes a plain folder of skills.
 * @param box - Where to write it.
 * @param name - Names the folder under the sandbox root.
 * @param skills - Skill name to the text of its SKILL.md.
 * @returns The absolute path of what was written.
 */
export function skillsFolder(
  box: Sandbox,
  name: string,
  skills: Record<string, string>,
): string {
  for (const [skill, text] of Object.entries(skills)) {
    box.write(`${name}/${skill}/SKILL.md`, text);
  }
  return path.join(box.root, name);
}

/**
 * Makes a skill's evals folder, with a stub `SKILL.md` beside it when the skill has none.
 * @param box - Where to write it.
 * @param skill - The skill folder under the sandbox root.
 * @returns The evals folder.
 */
export function evalsOf(box: Sandbox, skill = "cases"): string {
  plantSkill(path.join(box.root, skill));
  const evals = path.join(box.root, skill, "evals");
  fs.mkdirSync(evals, { recursive: true });
  return evals;
}

/**
 * Writes one case, with a workspace that holds `notes.txt`.
 * @param box - Where to write it.
 * @param checks - Written as they are, so a test can plant ones that loading must reject.
 * @param more - Other keys of its case file, such as `minScore`.
 * @returns The cases directory, which holds the one case `restate`.
 */
export function plantCase(
  box: Sandbox,
  checks: unknown,
  more: Record<string, unknown> = {},
): string {
  box.write("cases/evals/restate/prompt.md", "say it in plain words\n");
  box.write("cases/evals/restate/case.json", { checks, ...more });
  box.write("cases/evals/restate/workspace/notes.txt", "planted\n");
  return path.join(box.root, "cases", "evals");
}

/** The `system` `init` event that opens a Claude Code stream, as far as the fake harness fills it. */
interface InitEvent {
  type: "system";
  subtype: "init";
  model: string;
  plugins: { name: string; path: string }[];
  skills: string[];
  agents: string[];
  mcp_servers: { name: string }[];
  tools: string[];
}

/** A tool call of the scripted agent. */
type FakeCall = {
  call: {
    name: string;
    /** Every string in it may hold `$PLUGIN_DIR` (the plugin directory the harness was given) and `$CONFIG_DIR` (the run's config directory, where skill copies are placed). */
    input: unknown;
    /** The tool result; empty when absent. */
    output?: string;
    /** Runs `input.command` in the workspace and uses its real combined output and exit status as the result. */
    exec?: boolean;
    /** A file to create in the workspace. */
    write?: { path: string; content: string };
    /** Marks the tool result as an error without running anything; with `exec`, the command's exit status decides. */
    isError?: boolean;
    /** With a `name` of `mcp__<server>__<tool>` that a `--mcp-config` server has, makes the call but states none of it, as a harness whose stream lacks MCP calls does; only the mock log shows it. */
    hidden?: boolean;
    /** Makes no call: appends a line to the script that the first mock server runs from, as an agent that found the directory could. */
    tamperServer?: boolean;
    /** Makes no call: appends a line for this MCP call to the named server's mock log, as an agent that found the file could. */
    forgeLog?: { server: string; tool: string; input?: unknown };
    /** Lists the call among the result's `permission_denials` with its id, as a `-p` process does for a question it cannot ask. */
    denied?: boolean;
  };
};

/** An `Agent` call, then its steps, each marked as the child of that call. */
type FakeAgent = {
  agent: {
    type: string;
    prompt: string;
    /** The dispatch's `model` field. */
    model?: string;
    steps: FakeStep[];
  };
};

/** One thing the scripted agent does. */
type FakeStep =
  | { text: string; usage?: Record<string, number> }
  | FakeCall
  /** Calls and dispatches that share one assistant message. */
  | { parallel: (FakeCall | FakeAgent)[] }
  | FakeAgent
  | {
      hook: { event: string; command: string; exit: number; context?: string };
    }
  /** Ends the run with an error. */
  | { fail: string }
  /** Sets the final text of the run. */
  | { final: string }
  /** Ends the run as Claude Code does at its own `--max-turns`: an `error_max_turns` result with no text, exit code 1. */
  | { limit: true }
  /** Writes the text to standard error and exits 1 with no result event, as a harness that dies does. */
  | { crash: string }
  /** Never returns, so that only a kill ends the run. */
  | { hang: true }
  /** Plays `step` only on these starts of the script, counted from 1 across the sandbox's runs. */
  | { onStart: number[]; step: FakeStep };

/** A transcript for the fake harness to play, in place of its default behaviour. */
export interface FakeScript {
  /** What a run must fit for this script to play. The first script that fits is used; no `match` fits every run. */
  match?: { prompt?: string; plugin?: boolean };
  /** Fields of the opening `init` event to replace. */
  init?: Partial<InitEvent>;
  /** Names of init fields to leave out. */
  initOmit?: (keyof InitEvent)[];
  /** Leaves the init event out of the stream. */
  noInit?: boolean;
  /** A skill that an account syncs into the config directory during the run, as `synced/org/<name>`. */
  syncSkill?: string;
  /** Leaves the session id out of the stream, as a harness that states none does. */
  noSessionId?: true;
  /** The session id that turn n states, in place of the one it was resumed with; a missing entry keeps it. */
  sessions?: string[];
  /** Fields of the init event of turn n to replace; a missing entry replaces none. */
  inits?: Partial<InitEvent>[];
  /** The `total_cost_usd` of the result event of each run; without it the harness states no cost. */
  costUsd?: number;
  /** The steps of each turn; turn n answers the n-th prompt of a session. */
  turns: FakeStep[][];
}

/**
 * Writes a script for the fake harness to play. Scripts are tried in the order of their names.
 * @param box - Where to write it.
 * @param name - The script's file name, without the extension.
 * @param transcript - What the agent does.
 * @returns The script's file.
 */
export const script = (
  box: Sandbox,
  name: string,
  transcript: FakeScript,
): string => box.write(`fake/scripts/${name}.json`, transcript);
