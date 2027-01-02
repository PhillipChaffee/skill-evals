import path from "node:path";

const ENV_ASSIGNMENT = /^[A-Za-z_]\w*=/;
// Commands that run another command, with the options of each that take a value.
const WRAPPERS: Record<string, Set<string>> = {
  env: new Set(["-u", "--unset", "-C", "--chdir", "-S"]),
  timeout: new Set(["-s", "--signal", "-k", "--kill-after"]),
  command: new Set(),
  nice: new Set(["-n", "--adjustment"]),
  sudo: new Set(["-u", "-g", "-h", "-p", "-C", "-D", "-R", "-T", "-U"]),
  npx: new Set(["-p", "--package"]),
  exec: new Set(["-a"]),
  time: new Set(["-f", "-o", "--format", "--output"]),
  nohup: new Set(),
  xargs: new Set(["-I", "-n", "-P", "-L", "-d", "-s", "-E", "-a"]),
};
// A wrapper's option, with its value when it takes one.
const WITH_VALUE = 2;

/**
 * Skips the options of a wrapper.
 * @param rest - The wrapper and the words after it.
 * @param name - The wrapper's name.
 * @param values - The options of the wrapper that take a value.
 * @returns How many words the wrapper and its options take, and `--` with them.
 */
function skipOptions(
  rest: string[],
  name: string,
  values: Set<string>,
): number {
  let next = 1;
  while (next < rest.length) {
    const word = rest[next] as string;
    if (word === "--") return next + 1;
    if (name === "env" && ENV_ASSIGNMENT.test(word)) next += 1;
    else if (!word.startsWith("-")) break;
    else next += values.has(word) ? WITH_VALUE : 1;
  }
  return next;
}

/**
 * Takes the wrappers off a command.
 * @param words - One command of a shell call.
 * @returns The command that runs: without `VAR=value` words, `env`, `timeout`, `command`, `nice`, `sudo`, `npx`, `xargs` and the like, and
 *   the options and values of each; empty when nothing runs.
 */
export function unwrapped(words: string[]): string[] {
  let rest = words;
  for (;;) {
    const at = rest.findIndex((word) => !ENV_ASSIGNMENT.test(word));
    if (at < 0) return [];
    rest = rest.slice(at);
    const name = path.basename(rest[0] as string);
    const values = Object.hasOwn(WRAPPERS, name) ? WRAPPERS[name] : undefined;
    if (values === undefined) return rest;
    const next = skipOptions(rest, name, values);
    // `timeout` takes its duration before the command.
    rest = rest.slice(name === "timeout" ? next + 1 : next);
  }
}
