export const MS_PER_SECOND = 1000;
// A timer takes at most 2^31 - 1 milliseconds, and Node turns a longer one into 1 millisecond.
/** The longest time limit in seconds that a timer takes. */
export const MAX_TIMEOUT_SECONDS = 2_147_483;

/**
 * Turns a time limit into a timer's delay.
 * @param seconds - The limit. One that no timer takes, over 24 days, becomes the longest that does.
 * @returns The milliseconds.
 */
export const timerMs = (seconds: number): number =>
  Math.min(seconds, MAX_TIMEOUT_SECONDS) * MS_PER_SECOND;
