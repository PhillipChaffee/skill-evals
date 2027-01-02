import { clean } from "../show-text.js";

/**
 * Puts text on one line that hides nothing, for a report that quotes what a harness, a judge or a case wrote.
 * @param text - Any text.
 * @returns The text with each run of white space as one space, and each control or invisible character written out.
 */
export const oneLine = (text: string): string =>
  clean(text.replace(/\s+/g, " ").trim());

/**
 * Quotes text in Markdown, so that markup, links and mentions in it stay text.
 * @param text - Any text; it is put on one line.
 * @returns A code span, whose fence is longer than any run of backticks in the text.
 */
export function codeSpan(text: string): string {
  const line = oneLine(text);
  const runs = line.match(/`+/g) ?? [];
  const fence = "`".repeat(Math.max(0, ...runs.map((run) => run.length)) + 1);
  const pad = line.startsWith("`") || line.endsWith("`") ? " " : "";
  return `${fence}${pad}${line}${pad}${fence}`;
}

/**
 * Words a list of reps.
 * @param reps - The numbers, in any order.
 * @returns "rep 2"; "reps 1-3, 5" for more.
 */
function repsText(reps: number[]): string {
  const ranges: { from: number; to: number }[] = [];
  for (const rep of [...reps].sort((a, b) => a - b)) {
    const last = ranges.at(-1);
    if (last?.to === rep - 1) last.to = rep;
    else ranges.push({ from: rep, to: rep });
  }
  const shown = ranges.map(({ from, to }) =>
    from === to ? String(from) : `${String(from)}-${String(to)}`,
  );
  return `${reps.length === 1 ? "rep" : "reps"} ${shown.join(", ")}`;
}

/**
 * Says each reason once, with the reps that share it.
 * @param found - The reps that have a reason, in any order.
 * @returns "reps 1-3: no match" for each different reason, in the order they first appear.
 */
export function reasonsByRep(
  found: { rep: number; reason: string }[],
): string[] {
  const byReason = new Map<string, number[]>();
  for (const { rep, reason } of found) {
    byReason.set(reason, [...(byReason.get(reason) ?? []), rep]);
  }
  return [...byReason].map(([reason, reps]) => `${repsText(reps)}: ${reason}`);
}
