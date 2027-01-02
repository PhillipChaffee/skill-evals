import type { CheckFieldDefs, CheckFields } from "./checks/fields.js";
import { FIELDS } from "./checks/fields.js";
import { regex } from "./checks/pattern.js";
import { fitsBy, normalizeAgent } from "./agents.js";
import { ruleOf } from "./dispatch-rule.js";
import type { ToolCall } from "./harnesses/shared.js";
import { countLines, longestString } from "./lines.js";
import { redact } from "./secrets.js";

/** The names of the fields that a matcher takes too. */
type MatcherKey = {
  [Key in keyof CheckFieldDefs]: CheckFieldDefs[Key] extends { matcher: true }
    ? Key
    : never;
}[keyof CheckFieldDefs];

/**
 * Describes tool calls: the one shape that every check that looks at calls uses. Every key that is set must fit. Its
 * keys are the entries of `FIELDS` marked `matcher`. The flags apply to `name` and `inputMatches` of this matcher only.
 * For an `mcp` call `name` fits when either the mapped name (`server.tool`) or the harness's own (`mcp__server__tool`)
 * matches, so a 0.0.1 check that named the native name keeps working; a pattern that rules a name out, such as
 * `^(?!tracker\.)`, must therefore rule out both forms.
 */
export type ToolMatcher = Pick<CheckFields, MatcherKey>;

/** The keys of a matcher that load, each with its definition. The JSON Schema is written from this. */
export const MATCHER_KEYS = Object.fromEntries(
  Object.entries(FIELDS).filter(([, def]) => def.matcher),
);
/** The names of a matcher's keys, in the order of `FIELDS`. */
export const MATCHER_NAMES = Object.keys(MATCHER_KEYS) as MatcherKey[];

/**
 * Picks the matcher that the keys of an object make.
 * @param from - A check or a matcher.
 * @returns The matcher keys that it sets.
 */
export const matcherOf = (from: ToolMatcher): ToolMatcher =>
  Object.fromEntries(
    MATCHER_NAMES.filter((key) => from[key] !== undefined).map((key) => [
      key,
      from[key],
    ]),
  );

/** A matcher with the end of the matching calls that counts, for `before` and `after`. */
export type EndMatcher = NonNullable<CheckFields["before"]>;

// The input of each call as JSON, written once however many checks and matchers look at it.
const INPUT_JSON = new WeakMap<ToolCall, string>();
const inputJson = (call: ToolCall): string => {
  let text = INPUT_JSON.get(call);
  if (text === undefined) {
    text = JSON.stringify(call.input ?? null);
    INPUT_JSON.set(call, text);
  }
  return text;
};

/**
 * Compiles a pattern once, for a check that tests many texts.
 * @param pattern - The source of a regular expression; absent for a test that every text passes.
 * @param flags - Its flags.
 * @returns A test of one text.
 */
export const tester = (
  pattern: string | undefined,
  flags: string | undefined,
): ((text: string) => boolean) => {
  if (pattern === undefined) return () => true;
  return regex(pattern, flags).test;
};

/**
 * Tells whether a call's kind fits a matcher's.
 * @param matcher - What the call must be.
 * @param call - A tool call of the run.
 * @param nameFits - Tests a name against the matcher's `name` pattern.
 * @returns True when the matcher names no kind or the call's own. For compatibility with 0.0.1, in which every MCP
 *   tool and Claude Code's `AskUserQuestion` had kind `other`, a matcher of kind `other` with no `name` also fits an
 *   `mcp` call, and it fits a `question` call whatever its `name` says (the name is tested on its own, and a question
 *   call's name is the harness's own, as in 0.0.1). A matcher of kind `other` also fits an `mcp` call when its `name` fits the call's
 *   native name (`mcp__server__tool`); a `name` that fits only the mapped name does not make it one, because no 0.0.1
 *   check could have written that.
 */
const kindFits = (
  matcher: ToolMatcher,
  call: ToolCall,
  nameFits: (name: string) => boolean,
): boolean =>
  matcher.kind === undefined ||
  call.kind === matcher.kind ||
  (matcher.kind === "other" &&
    (call.kind === "mcp" || call.kind === "question") &&
    (matcher.name === undefined ||
      call.kind === "question" ||
      (call.native !== undefined && nameFits(call.native))));

/**
 * Compiles a matcher once, for a check that tests many calls.
 * @param matcher - What a call must be.
 * @returns A test of one call: true when every key the matcher sets fits. The kind is equal, and the patterns,
 *   compiled with the matcher's own flags, find a match in the tool name and in the input written as JSON.
 */
function compileMatcher(matcher: ToolMatcher): (call: ToolCall) => boolean {
  const name = tester(matcher.name, matcher.flags);
  const input = tester(matcher.inputMatches, matcher.flags);
  const { inputLinesMax, inputLinesMin, minDurationMs, maxDurationMs, by } =
    matcher;
  const agent =
    matcher.dispatches === undefined
      ? undefined
      : normalizeAgent(matcher.dispatches);
  const longest = (call: ToolCall): number =>
    countLines(longestString(call.input));
  return (call) =>
    fitsBy(by, call.agent) &&
    (agent === undefined ||
      (call.kind === "subagent" && ruleOf(call, agent) !== null)) &&
    kindFits(matcher, call, name) &&
    (name(call.name) || (call.native !== undefined && name(call.native))) &&
    input(inputJson(call)) &&
    (inputLinesMax === undefined || longest(call) <= inputLinesMax) &&
    (inputLinesMin === undefined || longest(call) >= inputLinesMin) &&
    (minDurationMs === undefined ||
      (call.durationMs !== undefined && call.durationMs >= minDurationMs)) &&
    (maxDurationMs === undefined ||
      (call.durationMs !== undefined && call.durationMs <= maxDurationMs));
}

/**
 * Tells whether a call fits a matcher.
 * @param matcher - What the call must be.
 * @param call - A tool call of the run.
 * @returns True when the call fits every key the matcher sets.
 */
export const matches = (matcher: ToolMatcher, call: ToolCall): boolean =>
  compileMatcher(matcher)(call);

/**
 * Finds the calls that fit a matcher.
 * @param all - Every tool call of the run.
 * @param matcher - What a call must be.
 * @returns The positions of the matching calls, in order.
 */
export function hitsOf(all: ToolCall[], matcher: ToolMatcher): number[] {
  const fits = compileMatcher(matcher);
  return all.flatMap((call, at) => (fits(call) ? [at] : []));
}

/**
 * Finds the first call that no matcher of a list ignores.
 * @param all - Every tool call of the run.
 * @param ignoring - The calls to drop.
 * @returns Its position, or -1 when every call is ignored or there is none.
 */
export function firstOutside(all: ToolCall[], ignoring: ToolMatcher[]): number {
  const skipped = ignoring.map(compileMatcher);
  return all.findIndex((call) => !skipped.some((fits) => fits(call)));
}

/**
 * Writes a matcher the way a reason names it.
 * @param matcher - Any matcher, or the matcher keys of a check.
 * @returns The keys it sets, as JSON.
 */
export const describeMatcher = (matcher: ToolMatcher): string =>
  JSON.stringify(matcherOf(matcher));

const INPUT_WIDTH = 80;
const NEIGHBOURS = 1;

const ID_TAIL = 6;
// The agent's type, and the tail of its id when it is not the main thread, so two agents of one type tell apart.
const agentWords = ({ agent }: ToolCall): string =>
  agent === undefined || agent.id === "main"
    ? "main"
    : `${agent.type}@${agent.id.slice(-ID_TAIL)}`;

// One line of a quote: `#<index> t<turn> <agent type> <kind> <name> <first 80 chars of the input as JSON>`.
const quoteLine = (call: ToolCall, position: number): string =>
  [
    `#${String(call.index ?? position)}`,
    `t${call.turn === undefined ? "?" : String(call.turn)}`,
    agentWords(call),
    call.kind,
    call.name,
    redact(JSON.stringify(call.input ?? null)).slice(0, INPUT_WIDTH),
  ].join(" ");

/**
 * Names a call the way a reason quotes it, by its place in the whole run. In a turn's slice a call's position is its
 * place among that turn's calls, but its `index` is its place in the run, which `show` and the quoted lines use.
 * @param calls - The calls a check looks at.
 * @param position - A position in `calls`.
 * @returns The call's own `index` when it has one, else the position, as text.
 */
export const callNo = (calls: ToolCall[], position: number): string =>
  String(calls[position]?.index ?? position);

/**
 * Quotes the part of a run's call list that a reason is about.
 * @param calls - Every tool call of the run, in order.
 * @param around - The positions in `calls` that matter. Each is quoted with the call before it and the call after it.
 *   None: the list from its start.
 * @param limit - The most calls to quote. Default: 12.
 * @returns One line per call, and a last line that counts the calls it left out; "(no tool calls)" for an empty list.
 */
export function quoteCalls(
  calls: ToolCall[],
  around: number[],
  limit = 12,
): string {
  if (calls.length === 0) return "(no tool calls)";
  const wanted =
    around.length === 0
      ? calls.map((_, position) => position)
      : [
          ...new Set(
            around.flatMap((at) =>
              [at - NEIGHBOURS, at, at + NEIGHBOURS].filter(
                (position) => position >= 0 && position < calls.length,
              ),
            ),
          ),
        ].sort((a, b) => a - b);
  const lines = wanted
    .slice(0, limit)
    .map((position) => quoteLine(calls[position] as ToolCall, position));
  const left = wanted.length - lines.length;
  return (left > 0 ? [...lines, `... ${String(left)} more`] : lines).join("\n");
}
