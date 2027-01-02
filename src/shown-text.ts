// What a terminal adds to a line to color it.
// eslint-disable-next-line no-control-regex
const COLOR = /\u001B\[[\d;]*m/g;
const FRONT_MATTER = /^---\r?\n[\s\S]*?\n---[ \t]*(?:\r?\n|$)/;
/** The lines that tell one text from another. */
const MEANINGFUL = /[\p{L}\p{N}]/u;
/** From this length on, the start of a line tells it, so that a line that a harness cut is still found. */
const LONG_LINE = 20;
const LINE_START = 200;
/** How many lines in a row show that a text was printed, and not that a search hit it. */
const IN_A_ROW = 5;
const FEWEST_IN_A_ROW = 3;

const linesOf = (text: string): string[] =>
  text
    .replace(COLOR, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => MEANINGFUL.test(line));

/**
 * Tells whether a printed line is a line of a file, after a line number, a file name or a mark of a `diff`.
 * @param printed - A line of an output.
 * @param line - A line of the file.
 * @returns True when the printed line ends with it, or holds the start of a long one.
 */
const isLine = (printed: string, line: string): boolean =>
  printed.endsWith(line) ||
  (line.length >= LONG_LINE && printed.includes(line.slice(0, LINE_START)));

/**
 * Splits off the front matter of a text.
 * @param text - A file.
 * @returns The lines of the front matter, and those of the body.
 */
function partsOf(text: string): { front: string[]; body: string[] } {
  const [front = ""] = FRONT_MATTER.exec(text) ?? [];
  return { front: linesOf(front), body: linesOf(text.slice(front.length)) };
}

/**
 * Tells whether an output shows any of a file that a command was asked to print.
 * @param output - What the command printed.
 * @param text - The file.
 * @returns True when a line of its body is in it, for a name and a description are no instructions; null when the file
 *   has no line to look for.
 */
export function showsSome(output: string, text: string): boolean | null {
  const { front, body } = partsOf(text);
  const lines = body.length > 0 ? body : front;
  if (lines.length === 0) return null;
  const printed = linesOf(output);
  return lines.some(
    (line) =>
      output.includes(line.slice(0, LINE_START)) &&
      printed.some((one) => isLine(one, line)),
  );
}

/**
 * Tells whether an output gave its reader a SKILL.md, whatever command printed it.
 * @param output - What the command printed.
 * @param text - The SKILL.md.
 * @returns True when the first lines of its body are there, in a row; a body of fewer lines counts with the lines of
 *   the front matter before it. So a search that hits some lines, a listing and a table of descriptions do not count,
 *   and neither does a text of under three lines, which a search would show whole.
 */
export function showsSkill(output: string, text: string): boolean {
  const { front, body: whole } = partsOf(text);
  const body = whole.slice(0, IN_A_ROW);
  const wanted = [
    ...front.slice(Math.max(0, front.length + body.length - IN_A_ROW)),
    ...body,
  ];
  const [first = ""] = wanted;
  if (body.length === 0 || wanted.length < FEWEST_IN_A_ROW) return false;
  if (!wanted.every((line) => output.includes(line.slice(0, LINE_START))))
    return false;
  const others = linesOf(text);
  let found = 0;
  for (const printed of linesOf(output)) {
    if (isLine(printed, wanted[found] ?? "")) found += 1;
    else if (others.some((line) => isLine(printed, line)))
      found = isLine(printed, first) ? 1 : 0;
    if (found === wanted.length) return true;
  }
  return false;
}
