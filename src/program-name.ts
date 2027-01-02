/**
 * Writes the start of a command line that a reader can copy.
 * @param env - The environment of this process.
 * @returns "npx skill-evals" when npm started it, because the program may not be on `PATH` then; else "skill-evals".
 */
export const programName = (env: Record<string, string | undefined>): string =>
  env["npm_command"] === undefined ? "skill-evals" : "npx skill-evals";
