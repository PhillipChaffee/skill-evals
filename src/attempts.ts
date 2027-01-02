import { messageOf } from "./scope.js";
import { MS_PER_SECOND } from "./seconds.js";
import { STATUS } from "./status.js";

const UNUSABLE_ATTEMPTS = 2;
const BUSY_ATTEMPTS = 5;
const FIRST_WAIT_MS = 1000;
const JITTER = 0.25;
const MAX_WAIT_MS = 120_000;
const GROWTH = 2;

/** A provider that could not answer now, and may answer after a wait. */
export interface Busy {
  /** The wait the provider asked for, in milliseconds; null when it named none. */
  afterMs: number | null;
}

/** What one request to a scoring model came to, as far as asking again depends on it. */
export interface Answered {
  /** Why there is no answer to read; null when there is one. */
  error: string | null;
  /** True when no second request can change the answer. */
  final?: boolean;
  /** True when the provider would reject every other request too: a bad key, no credit, an unknown model. */
  rejected?: boolean;
  busy?: Busy | null;
}

/** An error response of a provider, with what it says about asking again. */
export class ProviderError extends Error {
  readonly rejected: boolean;
  readonly busy: Busy | null;

  /**
   * Keeps what the response says besides its message.
   * @param message - What to show.
   * @param rejected - Whether the provider would reject every other request too.
   * @param busy - The wait it asked for; null when a wait does not help.
   */
  constructor(message: string, rejected: boolean, busy: Busy | null) {
    super(message);
    this.rejected = rejected;
    this.busy = busy;
  }
}

/**
 * Reads the wait that a response asks for.
 * @param headers - The response's headers: `retry-after-ms`, or `retry-after` in seconds or as a date.
 * @returns The wait in milliseconds; null when the response names none that can be read.
 */
function askedWait(headers: Headers): number | null {
  const ms = Number.parseFloat(headers.get("retry-after-ms") ?? "");
  if (ms >= 0) return ms;
  const after = headers.get("retry-after") ?? "";
  const seconds = Number(after);
  if (after.trim() !== "" && seconds >= 0) return seconds * MS_PER_SECOND;
  const until = Date.parse(after) - Date.now();
  return Number.isNaN(until) ? null : Math.max(0, until);
}

/**
 * Tells whether an error response is worth waiting for.
 * @param status - The HTTP status.
 * @param headers - The response's headers; `x-should-retry` wins over the status.
 * @returns The wait the provider asked for; null when a wait does not help.
 */
export function busyOf(status: number, headers: Headers): Busy | null {
  const told = headers.get("x-should-retry");
  const passing =
    status === STATUS.timeout ||
    status === STATUS.conflict ||
    status === STATUS.tooManyRequests ||
    status >= STATUS.serverError;
  return told === "true" || (passing && told !== "false")
    ? { afterMs: askedWait(headers) }
    : null;
}

/**
 * Settles the wait before the next request.
 * @param made - How many requests were made.
 * @param last - What the last one came to.
 * @returns The wait in milliseconds; null when there is no next request.
 */
function nextWait(made: number, last: Answered): number | null {
  if (last.final || last.rejected) return null;
  if (!last.busy) return made < UNUSABLE_ATTEMPTS ? 0 : null;
  if (made >= BUSY_ATTEMPTS) return null;
  const wait =
    last.busy.afterMs ??
    FIRST_WAIT_MS * GROWTH ** (made - 1) * (1 + Math.random() * JITTER);
  return wait > MAX_WAIT_MS ? null : wait;
}

/**
 * Asks a scoring model until it gives a usable answer: once more at once after an unusable one, and up to four times
 * more after a wait when the provider is busy (HTTP 408, 409, 429 or 5xx). The wait is what the provider asked for, else
 * 1, 2, 4 and 8 seconds. A provider that asks for more than two minutes is not waited for.
 * @param ask - Sends the request.
 * @param read - Takes the result from a reply; it throws when the reply holds none.
 * @returns Every reply, and the result, or null and why the last reply was unusable.
 */
export async function askUntil<Reply extends Answered, Result>(
  ask: () => Promise<Reply>,
  read: (reply: Reply) => Result,
): Promise<{ replies: Reply[]; result: Result | null; failure: string }> {
  const replies: Reply[] = [];
  for (;;) {
    const reply = await ask();
    replies.push(reply);
    let failure = reply.error;
    if (failure === null) {
      try {
        return { replies, result: read(reply), failure: "" };
      } catch (error) {
        failure = messageOf(error);
      }
    }
    const wait = nextWait(replies.length, reply);
    if (wait === null) return { replies, result: null, failure };
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
}
