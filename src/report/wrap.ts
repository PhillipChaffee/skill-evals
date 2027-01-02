// What a line that continues another starts with, after the other's own indent.
const HANG = "  ";
const CUT = "...";

/**
 * Breaks a line between its words.
 * @param text - Text on one line, which may be indented.
 * @param width - The most characters of a line. A word that is longer has a line of its own.
 * @returns The lines. Each one after the first is indented two characters more than the first.
 */
export function wrap(text: string, width: number): string[] {
  const indent = " ".repeat(text.length - text.trimStart().length);
  const lines: string[] = [];
  let line = "";
  for (const word of text.slice(indent.length).split(" ")) {
    if (line === "") line = indent + word;
    else if (line.length + 1 + word.length <= width) line += ` ${word}`;
    else {
      lines.push(line);
      line = indent + HANG + word;
    }
  }
  return [...lines, line];
}

/**
 * Shortens text that does not fit.
 * @param text - Text on one line.
 * @param width - The most characters.
 * @returns The text, or its start with "..." after it.
 */
export const fitted = (text: string, width: number): string =>
  text.length <= width
    ? text
    : text.slice(0, Math.max(1, width - CUT.length)) + CUT;
