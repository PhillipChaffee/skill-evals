import { UsageError } from "./scope.js";

export const MS_PER_SECOND = 1000;
// A timer takes at most 2^31 - 1 milliseconds, and Node turns a longer one into 1 millisecond.
const MAX_TIMEOUT_SECONDS = 2_147_483;

/**
 * Turns a time limit into a timer's delay.
 * @param seconds - The limit. One that no timer takes, over 24 days, becomes the longest that does.
 * @returns The milliseconds.
 */
export const timerMs = (seconds: number): number =>
  Math.min(seconds, MAX_TIMEOUT_SECONDS) * MS_PER_SECOND;

/**
 * Rejects a time limit that no timer takes.
 * @param name - The option's name, for the message.
 * @param seconds - The value.
 * @throws {UsageError} When it is not a positive integer of seconds that a timer takes.
 */
export function requireSeconds(name: string, seconds: number): void {
  if (!(
    Number.isInteger(seconds) &&
    seconds >= 1 &&
    seconds <= MAX_TIMEOUT_SECONDS
  )) {
    throw new UsageError(
      `${name} must be a positive integer of seconds, at most ${String(MAX_TIMEOUT_SECONDS)}`,
    );
  }
}
