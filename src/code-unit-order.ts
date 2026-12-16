/**
 * Orders texts by UTF-16 code unit, which gives the same order on every machine, unlike `localeCompare`.
 * @param x - A text.
 * @param y - Another text.
 * @returns A negative number, zero or a positive number, as `sort` takes.
 */
export const byCodeUnit = (x: string, y: string): number =>
  x < y ? -1 : x > y ? 1 : 0;
