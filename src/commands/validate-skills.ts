import type { Case } from "../cases/cases.js";
import { allChecks } from "../cases/case-checks.js";
import type { Located } from "../harnesses/index.js";
import { SHIPPED_SKILLS } from "../harnesses/shipped-skills.js";
import type { Lint } from "../lint.js";
import type { Subject } from "../subject/subject.js";

// The check that may name a skill the subject does not have: that it is absent is what it checks.
const MAY_NAME_ABSENT = "skill_not_available";

/**
 * Warns about names of skills that the subject does not have, and, for the baseline subject, that none was checked.
 * @param cases - The loaded cases.
 * @param context - The lint context.
 * @param context.subject - The subject; null when it did not resolve.
 * @param context.casesDir - The cases directory, which the line for the subject "none" names.
 * @returns One warning for each `targets` entry and each check `skill` that is not a skill of the subject, except on
 *   `skill_not_available`, which expects it to be absent; for the subject "none", one line saying names were not checked.
 */
export function skillNames(
  cases: Case[],
  { subject, casesDir }: { subject: Subject | null; casesDir: string },
): Lint[] {
  if (subject === null || subject.kind === "none") {
    const why = subject ? "the subject is none" : "the subject did not resolve";
    return [
      {
        level: "warning",
        caseId: casesDir,
        text: `${why}, so skill names were not checked`,
      },
    ];
  }
  const known = `skills of the subject: ${subject.skills.join(", ") || "none"}`;
  const unknown = (name: string): boolean => !subject.skills.includes(name);
  const why = (name: string): string =>
    name.includes(":")
      ? `"${name}" is plugin-prefixed; checks name skills without the plugin prefix`
      : `names the skill "${name}", which is not a skill of the subject (${known})`;
  return cases.flatMap((one) => [
    ...one.targets.filter(unknown).map((name): Lint => ({
      level: "warning",
      caseId: one.id,
      text: `targets names "${name}", which is not a skill of the subject (${known})`,
    })),
    ...allChecks(one).flatMap((check) =>
      check.skill !== undefined &&
      check.type !== MAY_NAME_ABSENT &&
      unknown(check.skill)
        ? [
            {
              level: "warning",
              caseId: one.id,
              text: `a ${check.type} check ${why(check.skill)}${check.type === "skill_not_loaded" ? ", so it can only pass" : ""}`,
            } satisfies Lint,
          ]
        : [],
    ),
  ]);
}

/**
 * Warns about skill names that an installed harness also gives to a skill of its own.
 * @param cases - The loaded cases.
 * @param context - The lint context.
 * @param context.harnesses - The installed harnesses.
 * @returns One warning for each harness, case and name that a target or a check of the case gives.
 */
export function shippedNames(
  cases: Case[],
  { harnesses }: { harnesses: Located[] },
): Lint[] {
  return harnesses.flatMap(({ harness }) =>
    cases.flatMap((one) => {
      const named = new Set([
        ...one.targets,
        ...allChecks(one).flatMap((check) => [
          ...(check.skill === undefined ? [] : [check.skill]),
          ...(check.anyOf ?? []),
        ]),
      ]);
      return (SHIPPED_SKILLS[harness.id] ?? [])
        .filter((name) => named.has(name))
        .map((name): Lint => ({
          level: "warning",
          caseId: one.id,
          text: `"${name}" is also a skill that ${harness.id} ships. A run without your skill, such as --a none, can load that one: skill_loaded does not count it, but the agent still works with it, so you compare your skill with the shipped one. Rename your skill to compare it with no skill`,
        }));
    }),
  );
}
