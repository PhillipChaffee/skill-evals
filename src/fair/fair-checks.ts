import fs from "node:fs";
import path from "node:path";
import { normalizeAgent } from "../agents.js";
import type { Case } from "../cases/cases.js";
import { matchersOf } from "../checks/by-needs.js";
import type { Check } from "../checks/index.js";
import type { ToolMatcher } from "../matchers.js";
import type { SubjectSummary } from "../subject/subject.js";

/** What the rule reads of a subject. A results file holds it, so an earlier command can be judged by the same rule. */
export type Side = Pick<
  SubjectSummary,
  "label" | "spec" | "options" | "kind" | "skills" | "agents" | "hooks"
>;

/** Something that a check asks for and that only a subject can bring, so a side without it cannot do what is asked. */
interface Asked {
  /** In words, after "does not have". */
  what: string;
  heldBy: (side: Side) => boolean;
}

/** A check that one side cannot be held to. */
interface Unfair {
  lacking: Side[];
  reason: string;
}

// The checks that name skills of a subject, whichever way they score a side without them: `skill_loaded` can only fail
// there, and `skill_not_loaded` can only pass.
const OF_SKILLS = new Set([
  "skill_loaded",
  "skill_not_loaded",
  "skill_available",
  "skill_not_available",
  "skill_file_read",
]);
const OF_HOOKS = new Set(["hook_fired", "context_injected"]);
// Where a run's own folders can hold hooks. Only Claude Code reports hooks.
const SETTINGS = [".claude/settings.json", ".claude/settings.local.json"];
const SKILL_TOOL = /^\^?skill\$?$/i;

/**
 * Lists what a check of skills asks for.
 * @param check - Any check.
 * @returns The skills it names. None for a check with `resolved: false`, which counts the calls that did not get the
 *   subject's skill: a side without the skill can make those.
 */
function skillsAsked(check: Check): Asked[] {
  if (!OF_SKILLS.has(check.type) || check.resolved === false) return [];
  const names = check.anyOf ?? (check.skill === undefined ? [] : [check.skill]);
  return [
    {
      what:
        names.length === 1
          ? `the skill ${String(names[0])}`
          : `any of the skills ${names.join(", ")}`,
      heldBy: ({ skills }) => names.some((name) => skills.includes(name)),
    },
  ];
}

/**
 * Lists what the matchers of a check ask for: a call of the skill tool, or an agent that a call starts or comes from.
 * @param check - Any check.
 * @returns A skill of any name, and each agent that is named. An agent that no subject brings, such as one the harness
 *   ships, is held by neither side, so the check counts.
 */
function callsAsked(check: Check): Asked[] {
  // A call that a check ignores is not asked for.
  const matchers: ToolMatcher[] = [
    check,
    ...matchersOf({ ...check, ignoring: [] }),
  ];
  const agents = [
    check.agent,
    ...matchers.flatMap(({ by, dispatches }) => [
      dispatches,
      typeof by === "object" ? by.agent : undefined,
    ]),
  ].filter((name) => name !== undefined);
  const callsSkill = matchers.some(
    ({ kind, name }) =>
      kind === "skill" || (name !== undefined && SKILL_TOOL.test(name)),
  );
  return [
    ...(callsSkill
      ? [{ what: "a skill", heldBy: ({ skills }: Side) => skills.length > 0 }]
      : []),
    ...[...new Set(agents)].map((agent): Asked => ({
      what: `the agent ${agent}`,
      heldBy: ({ agents: held }) =>
        (held ?? []).some(
          (name) => normalizeAgent(name) === normalizeAgent(agent),
        ),
    })),
  ];
}

/**
 * Tells whether a case puts hooks of its own in the run, which then fire on every side.
 * @param caseDef - The case, with the folders it copies.
 * @returns True when a settings file in its workspace, its home or a shared fixture has a `hooks` key.
 */
const bringsHooks = (caseDef: Case): boolean =>
  [caseDef.workspaceDir, caseDef.homeDir, ...caseDef.fixtureDirs]
    .flatMap((dir) =>
      dir === null ? [] : SETTINGS.map((file) => path.join(dir, file)),
    )
    .some(
      (file) =>
        fs.existsSync(file) && /"hooks"/.test(fs.readFileSync(file, "utf8")),
    );

/**
 * Lists what a check of hooks asks for.
 * @param check - Any check.
 * @param caseDef - The case the check is in.
 * @returns A hook of the event that it names, or any hook; none for a case that brings its own hooks, and for a check
 *   that reads rules only. A subject whose hooks are not known counts as one that has them.
 */
function hooksAsked(check: Check, caseDef: Case): Asked[] {
  if (!OF_HOOKS.has(check.type) || check.source === "rules") return [];
  if (bringsHooks(caseDef)) return [];
  const { event } = check;
  return [
    {
      what: event === undefined ? "a hook" : `a ${event} hook`,
      heldBy: ({ kind, options, hooks }) => {
        if (kind === "none" || options?.includes("hooks=off")) return false;
        if (hooks === undefined) return true;
        return event === undefined ? hooks.length > 0 : hooks.includes(event);
      },
    },
  ];
}

const OWN_FILES: Asked = {
  what: "files of its own that a run could change",
  heldBy: ({ kind }) => kind !== "none",
};

/**
 * Names a side the way the report does.
 * @param side - What the command compares.
 * @returns Its label in capitals, then what the user typed, as in `A (none)`.
 */
function nameOf(side: Side): string {
  const { label, spec, options } = side;
  const given = options ? `${spec}:${options}` : spec;
  return label === given
    ? label.toUpperCase()
    : `${label.toUpperCase()} (${given})`;
}

/**
 * Finds why a check cannot be held against every side of a comparison.
 * @param check - Any check of a case.
 * @param caseDef - The case that holds the check, and maybe hooks of its own.
 * @param sides - The subjects that are compared; one subject is no comparison.
 * @returns The sides that lack what the check asks for, and the words for it, when at least one side has it and another
 *   does not; null when every side has it or none does, since then no side is ahead by it.
 */
function unfair(
  check: Check,
  caseDef: Case,
  sides: readonly Side[],
): Unfair | null {
  const asked = [
    ...skillsAsked(check),
    ...callsAsked(check),
    ...hooksAsked(check, caseDef),
    ...(check.type === "subject_unchanged" ? [OWN_FILES] : []),
  ];
  for (const { what, heldBy } of asked) {
    const lacking = sides.filter((side) => !heldBy(side));
    if (lacking.length === 0 || lacking.length === sides.length) continue;
    return {
      lacking,
      reason: `${lacking.map(nameOf).join(" and ")} ${lacking.length === 1 ? "does" : "do"} not have ${what}`,
    };
  }
  return null;
}

/** A check that carries why it does not count in a comparison. Scoring copies it to the check's result. */
type Marked = Check & { notCounted?: string };

/**
 * Marks the checks that do not count in the run's score, because one of the compared subjects lacks what they ask for.
 * They are marked for every subject alike, so that all runs of a case are scored on the same checks. A precondition
 * has no part in the score, so it is marked only for the subject that cannot meet it, and still guards the others.
 * @param caseDef - The case as the harness runs it.
 * @param sides - The subjects of the command.
 * @param label - The subject whose run is scored.
 * @returns A copy of the case with a `notCounted` reason on those checks; on none of them for one subject.
 */
export function fairCase(
  caseDef: Case,
  sides: readonly Side[],
  label: string,
): Case {
  const mark = (check: Check, reason: string | undefined): Marked =>
    reason === undefined ? check : { ...check, notCounted: reason };
  const all = (checks: Check[]): Marked[] =>
    checks.map((check) => mark(check, unfair(check, caseDef, sides)?.reason));
  return {
    ...caseDef,
    checks: all(caseDef.checks),
    turns:
      caseDef.turns?.map((turn) => ({ ...turn, checks: all(turn.checks) })) ??
      null,
    ...(caseDef.preconditions && {
      preconditions: caseDef.preconditions.map((check) => {
        const found = unfair(check, caseDef, sides);
        const own = found?.lacking.some((side) => side.label === label);
        return mark(check, own === true ? found?.reason : undefined);
      }),
    }),
  };
}
