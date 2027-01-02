import type { TranscriptEvent } from "../harnesses/shared.js";
import { resultsByCall } from "../transcript.js";
import type { Side } from "./fair-checks.js";

// A command that prints files, up to the end of that command.
const PRINTS = /\b(?:cat|head|tail|less|bat|nl|awk|sed)\b[^|;&\n]*/g;
// The number of a line, which a tool may write before it.
const NUMBER = "[ \\t\\d\u2192]{0,12}";
const escaped = (name: string): string =>
  name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Lists the skills that other compared subjects have and this one lacks. A run of this one should not see them.
 * @param label - The subject of a run.
 * @param sides - Every subject of the command.
 * @returns The names, sorted; none for one subject.
 */
export function skillsLacking(label: string, sides: readonly Side[]): string[] {
  const held = (own: boolean): string[] =>
    sides
      .filter((side) => (side.label === label) === own)
      .flatMap(({ skills }) => skills);
  const has = new Set(held(true));
  return [...new Set(held(false))].filter((name) => !has.has(name)).sort();
}

/**
 * Makes the pattern of the front matter that holds a skill's name in its first lines.
 * @param name - The skill.
 * @returns The pattern. Each line may start with its number, as the read tool of Claude Code writes it.
 */
const frontMatter = (name: string): RegExp =>
  new RegExp(
    `^${NUMBER}---[ \\t\\r]{0,4}\\n(?:[^\\n]*\\n){0,8}?${NUMBER}name:[ \\t]{0,4}["']?${escaped(name)}["']?[ \\t\\r]{0,4}$`,
    "m",
  );

/**
 * Tells whether one call gave the agent the text of a skill that the harness did not give it.
 * @param call - A tool call.
 * @param result - What it returned; undefined when the stream shows nothing.
 * @param name - The skill.
 * @returns True when the output holds the front matter of that skill's `SKILL.md`, or when a read, or a shell command
 *   that prints files, names `<skill>/SKILL.md` and did not fail. A search or a listing that only shows the path is no
 *   read: it gives the agent nothing of what the skill says.
 */
function opens(
  call: TranscriptEvent,
  result: TranscriptEvent | undefined,
  name: string,
): boolean {
  if (frontMatter(name).test(String(result?.output))) return true;
  if (result?.isError) return false;
  const file = new RegExp(`(?:^|[/"'\\s])${escaped(name)}[/\\\\]+SKILL\\.md`);
  const input = Object.values(Object(call.input) as Record<string, unknown>)
    .filter((value) => typeof value === "string")
    .join("\n");
  if (call.kind === "read") return file.test(input);
  const printed = [...input.matchAll(PRINTS)].map(([command]) => command);
  return call.kind === "shell" && file.test(printed.join("\n"));
}

/**
 * Says which skills the agent of a run read, although its subject does not have them. Without a sandbox the agent can
 * search the whole computer, and the project that holds the skill is on it.
 * @param events - The run's transcript.
 * @param lacks - What `skillsLacking` returned for the run's subject; absent for none.
 * @returns The part of the run's record: the names that it read, in the order of `lacks`; empty when it read none.
 */
export function openedField(
  events: TranscriptEvent[],
  lacks: readonly string[] = [],
): { openedSkills?: string[] } {
  if (lacks.length === 0) return {};
  const results = resultsByCall(events);
  const calls = events.filter(({ type }) => type === "tool_call");
  const openedSkills = lacks.filter((name) =>
    calls.some((call, position) => opens(call, results.get(position), name)),
  );
  return openedSkills.length === 0 ? {} : { openedSkills };
}
