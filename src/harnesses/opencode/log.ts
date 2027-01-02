import { isUsedUp } from "../rate-limit.js";

// The errors that OpenCode 1.19.6 logs for a model request: one that it may try again, and one that ended the run.
const ENTRY =
  /level=ERROR .*message=(?:"stream error"|failed) .*?\berror(?:\.error)?=("(?:[^"\\]|\\.)*")/g;

/**
 * Finds the last error of a model request in OpenCode's log. On a used-up limit OpenCode waits as long as the provider
 * says, which is an hour or more for its free models, and prints nothing.
 * @param stderr - What a process with `--print-logs` wrote to standard error.
 * @returns The error's text, and whether it is a used-up limit; null for none.
 */
export function loggedError(
  stderr: string,
): { error: string; final: boolean } | null {
  const quoted = [...stderr.matchAll(ENTRY)].at(-1)?.[1];
  if (quoted === undefined) return null;
  const error = JSON.parse(quoted) as string;
  return { error, final: isUsedUp(error) };
}
