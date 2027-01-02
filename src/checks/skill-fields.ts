import type { SkillVia } from "../skill-events.js";
import { REAL_VIAS } from "../skill-events.js";
import { UsageError } from "../scope.js";
import type { FieldDef, FieldParser } from "./fields.js";

// The mechanism a harness that puts a skill into the context itself would report; no harness produces it yet.
const RESERVED_VIA = "injected";

/**
 * Reads a `via`: one mechanism, or a non-empty list of them.
 * @param value - The parsed value.
 * @param at - Where it is, and what it is.
 * @returns The value, unchanged.
 * @throws {UsageError} When it names `"injected"`, which is reserved, or is not one of the field's allowed words, or a
 *   non-empty list of them.
 */
export const parseVias: FieldParser<SkillVia | SkillVia[]> = (value, at) => {
  const given: unknown[] = Array.isArray(value) ? value : [value];
  const allowed = at.def.values ?? [];
  if (given.includes(RESERVED_VIA)) {
    throw new UsageError(
      `${at.where}: "${at.name}" "${RESERVED_VIA}" is not supported yet: no harness produces it. Name ${allowed.join(", ")}, or a list of them`,
    );
  }
  if (
    given.length === 0 ||
    !given.every((one) => typeof one === "string" && allowed.includes(one))
  ) {
    throw new UsageError(
      `${at.where}: "${at.name}" must be one of ${allowed.join(", ")}, or a list of them`,
    );
  }
  return value as SkillVia | SkillVia[];
};

// The fields of the checks of how a skill reached the agent, in the order the docs list them.
export const SKILL_FIELDS = {
  via: {
    type: "vias",
    values: REAL_VIAS,
    expected: "a mechanism, or a list of them",
    meaning:
      'How the skill reached the agent: `"skill_tool"` (a call of the harness\'s skill tool), `"file_read"` (a read-kind call of a file in the skill\'s directory), `"shell_read"` (a shell command whose output gave the agent the text of such a file, as `cat` or `find ... -exec cat` does; a few lines that a search hit do not count), or a list of them. `"injected"`, for a harness that puts a skill into the context itself, is not supported yet: no harness produces it, so a case that names it does not load.',
    default: { value: { "*": REAL_VIAS }, note: "the three real mechanisms" },
  },
  resolved: {
    type: "bool",
    meaning:
      "For `skill_loaded` and `skill_not_loaded`: true counts only the calls that gave the agent a skill of the loaded subject. False counts only the calls of the skill tool that named a skill and did not: the call failed, or the skill was not the subject's, such as one the harness ships. On a harness without `toolOutputs`, a failed call of a skill that the subject has cannot be told from a load.",
    default: { value: { "*": true } },
  },
} satisfies Record<string, FieldDef>;
