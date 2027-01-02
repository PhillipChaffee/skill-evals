import type { Case } from "../cases/cases.js";
import { allChecks } from "../cases/case-checks.js";
import { matchersOf } from "../checks/by-needs.js";
import type { Lint } from "../lint.js";

/**
 * Warns about matchers that can never fit a call: `dispatches` fits a `subagent` call only, so a `kind` beside it that
 * is anything else rules out every call.
 * @param cases - The loaded cases.
 * @returns One warning for each check, its own fields or a matcher in it, that sets `dispatches` with such a `kind`.
 */
export function dispatchKinds(cases: Case[]): Lint[] {
  return cases.flatMap((one) =>
    allChecks(one).flatMap((check) =>
      [check, ...matchersOf(check)]
        .filter(
          (matcher) =>
            matcher.dispatches !== undefined &&
            matcher.kind !== undefined &&
            matcher.kind !== "subagent",
        )
        .map((matcher): Lint => ({
          level: "warning",
          caseId: one.id,
          text: `a ${check.type} check has a matcher with kind "${String(matcher.kind)}" and dispatches "${String(matcher.dispatches)}", which can never match: dispatches fits only a call of kind "subagent"`,
        })),
    ),
  );
}

// A call's input is an object, or a text where the harness has no more, and it is tested as JSON: nothing in it stands
// before the first `{` or quote, and nothing after the last.
const DEAD_START = /^\^[\w/' -]/;
const DEAD_END = /(?<!\\)[\w/' -]\$$/;
// JSON has a bare quote only around a whole text, and `\\"` inside one.
const DEAD_QUOTE = /(?<!\\)[\w =-]"[\w ./-]/;
// A pattern with a choice or a lookaround may match in spite of a part that cannot.
const MAY_STILL_MATCH = /\||\(\?/;

/**
 * Warns about `inputMatches` patterns that no call can fit, with which `tool_not_called` passes every run.
 * @param cases - The loaded cases.
 * @returns One warning for each pattern, in a check or in a matcher of one, that is written for the plain command.
 */
export function deadInputs(cases: Case[]): Lint[] {
  return cases.flatMap((one) =>
    allChecks(one).flatMap((check) =>
      [check, ...matchersOf(check)].flatMap(({ inputMatches }): Lint[] =>
        inputMatches !== undefined &&
        !MAY_STILL_MATCH.test(inputMatches) &&
        [DEAD_START, DEAD_END, DEAD_QUOTE].some((dead) =>
          dead.test(inputMatches),
        )
          ? [
              {
                level: "warning",
                caseId: one.id,
                text: `a ${check.type} check has inputMatches /${inputMatches}/, which can never match: it is tested against the call's input as JSON, such as {"command":"git commit -m \\"wip\\""}. Leave out ^ and $; the pattern \\\\" matches a quote inside the command`,
              },
            ]
          : [],
      ),
    ),
  );
}

// `[jt]` after other characters of a name, or `[0-9]`, `[!a]` and `[^a]` anywhere. A whole name or the start of one,
// such as `[id].tsx` or `[...slug]`, is a file that some frameworks name so.
const CLASS = /[^/[]\[[^\]/]+\]|\[[!^][^\]/]+\]|\[(?:[^\]/]-[^\]/])+\]/;

/**
 * Warns about paths with a character class, which a path does not have: with one, `file_absent` and `file_lacks` pass
 * every run.
 * @param cases - The loaded cases.
 * @returns One warning for each such path.
 */
export function deadPaths(cases: Case[]): Lint[] {
  return cases.flatMap((one) =>
    allChecks(one).flatMap(({ type, path, allow = [], ignore = [] }) =>
      [...(path === undefined ? [] : [path]), ...allow, ...ignore]
        .filter((file) => CLASS.test(file))
        .map((file): Lint => ({
          level: "warning",
          caseId: one.id,
          text: `a ${type} check has the path "${file}", in which [ and ] stand for themselves and not for a choice of characters: write a choice as {a,b}`,
        })),
    ),
  );
}
