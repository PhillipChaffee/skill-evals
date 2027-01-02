import { closest } from "./closest.js";
import type { Flag } from "./flags/flags.js";
import { FLAGS } from "./flags/flags.js";
import { UsageError } from "./scope.js";
import type { CommandDoc } from "./usage.js";
import { commandsTaking } from "./usage.js";

// What other test tools call the command that compares two versions.
const ALSO_RUN = ["test", "eval", "compare", "bench"];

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
  const meant = ALSO_RUN.includes(name)
    ? "run"
    : closest(name, Object.keys(commands));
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
