import type { Flag } from "./flags/flags.js";
import { FLAGS } from "./flags/flags.js";
import { UsageError } from "./scope.js";
import type { CommandDoc } from "./usage.js";
import { commandsTaking } from "./usage.js";

// Two words further apart than this, or than a third of the letters, are two words and not one with a typo.
const MOST = 2;
const SHARE = 3;

/**
 * Counts the edits between two words.
 * @param typed - One word.
 * @param known - The other.
 * @returns The fewest letters added, left out or replaced that turn one into the other.
 */
function edits(typed: string, known: string): number {
  let above = Array.from({ length: known.length + 1 }, (_, at) => at);
  for (const [i, letter] of Array.from(typed).entries()) {
    const row = [i + 1];
    for (const [j, other] of Array.from(known).entries()) {
      row.push(
        Math.min(
          (row[j] ?? 0) + 1,
          (above[j + 1] ?? 0) + 1,
          (above[j] ?? 0) + (letter === other ? 0 : 1),
        ),
      );
    }
    above = row;
  }
  return above.at(-1) ?? 0;
}

/**
 * Finds the word that someone most likely meant.
 * @param typed - What they typed.
 * @param known - The words there are.
 * @returns The nearest one; undefined when none is near enough to be a typo.
 */
export function closest(
  typed: string,
  known: readonly string[],
): string | undefined {
  return known
    .map((word) => ({ word, distance: edits(typed, word) }))
    .filter(
      ({ word, distance }) =>
        distance <= Math.min(MOST, Math.ceil(word.length / SHARE)),
    )
    .sort((x, y) => x.distance - y.distance)[0]?.word;
}

/**
 * Words a command that does not exist.
 * @param name - What was typed.
 * @param commands - Every command.
 * @returns The error, in one line, with the command that was most likely meant.
 */
export function unknownCommand(
  name: string,
  commands: Record<string, CommandDoc>,
): UsageError {
  const meant = closest(name, Object.keys(commands));
  return new UsageError(
    `unknown command "${name}"${meant === undefined ? "." : `: did you mean "${meant}"?`} See skill-evals --help`,
  );
}

/**
 * Words a flag that a command does not take.
 * @param name - The command's name.
 * @param typed - The flag with its dashes, as it was typed.
 * @param commands - Every command.
 * @returns The error, in one line: the flag of the command that was most likely meant, or the commands that take it.
 */
export function unknownFlag(
  name: string,
  typed: string,
  commands: Record<string, CommandDoc>,
): UsageError {
  const flag = typed.replace(/^-+/, "");
  const meant = closest(flag, commands[name]?.flags ?? []);
  const applies = Object.hasOwn(FLAGS, flag)
    ? `: it applies to ${commandsTaking(commands, flag as Flag).join(", ")}.`
    : ".";
  return new UsageError(
    `Unknown option '${typed}' for ${name}${meant === undefined ? applies : `: did you mean --${meant}?`} See skill-evals ${name} --help`,
  );
}
