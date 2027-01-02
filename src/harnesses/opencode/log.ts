// The errors that OpenCode 1.19.6 logs for a model request: one that it may try again, and one that ended the run.
const ENTRY =
  /level=ERROR .*message=(?:"stream error"|failed) .*?\berror(?:\.error)?=("(?:[^"\\]|\\.)*")/g;
// OpenCode waits as long as the provider says, which is an hour or more for its free models, and prints nothing.
const USED_UP = /usage limit reached|free usage exceeded/i;

/**
 * Finds the last error of a model request in OpenCode's log.
 * @param stderr - What a process with `--print-logs` wrote to standard error.
 * @returns The error's text, and whether it is a used-up limit, which OpenCode only waits on; null for none.
 */
export function loggedError(
  stderr: string,
): { error: string; final: boolean } | null {
  const quoted = [...stderr.matchAll(ENTRY)].at(-1)?.[1];
  if (quoted === undefined) return null;
  const error = JSON.parse(quoted) as string;
  return { error, final: USED_UP.test(error) };
}
