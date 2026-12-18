/** One thing `validate` has to say about a suite. */
export interface Lint {
  /** A problem makes the command exit 2; a warning does not. */
  level: "problem" | "warning";
  /** The case's id, or the cases directory for a fault of the suite as a whole. */
  caseId: string;
  text: string;
}

/**
 * Writes one finding as the line that `validate` prints for it.
 * @param lint - A problem or a warning.
 * @returns The level, the case's id and the text, as `<level> <case id>: <text>`.
 */
export const lintLine = (lint: Lint): string =>
  `${lint.level} ${lint.caseId}: ${lint.text}`;
