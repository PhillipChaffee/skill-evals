/**
 * The `min` of a count: the check's own, else 1, and 0 when `max` is 0, which could never pass with a minimum of 1.
 * @param check - The fields the check sets.
 * @param check.min - The check's `min`, when set.
 * @param check.max - The check's `max`, when set.
 * @returns The `min` that the rule applies.
 */
export const minOf = (check: {
  min?: number | undefined;
  max?: number | undefined;
}): number => check.min ?? (check.max === 0 ? 0 : 1);
