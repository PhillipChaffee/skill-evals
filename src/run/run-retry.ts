import type { Gate } from "../gate.js";
import type { RetryKind } from "../retry.js";
import { MS_PER_SECOND } from "../seconds.js";
import type { RunRecord } from "./run.js";
import { runAttempt } from "./run.js";
import type { RunPlan } from "./run-plan.js";

/**
 * How long a rate-limited run waits before its next attempt, for each attempt it has made: the wait is this times the
 * number of the attempt that failed. A crash or a timeout is tried again at once.
 */
export const RATE_LIMIT_BACKOFF_MS = 30_000;

/** A failed attempt that is about to be made again. */
interface FailedAttempt {
  kind: RetryKind;
  error: string;
  /** The number of the attempt, from 1. */
  attempt: number;
  /** How long the next attempt waits, in milliseconds. */
  waitMs: number;
}

/**
 * Says why a run is made again, so that a wait is not taken for a hang.
 * @param failed - The attempt that failed.
 * @returns The reason, the first line of the error, and the wait if there is one.
 */
export function retryText(failed: FailedAttempt): string {
  const [error = ""] = failed.error.split("\n", 1);
  const seconds = Math.round(failed.waitMs / MS_PER_SECOND);
  const wait = seconds > 0 ? ` in ${String(seconds)} s` : "";
  return `${failed.kind} (${error}); trying again${wait}`;
}

/** How a run is retried. */
export interface RetryOptions {
  /** The most attempts after the first. */
  retries: number;
  /** The gate, asked before each retry; every attempt's cost is added to it. */
  gate: Gate;
  /** Told before each retry. */
  onRetry?: ((failed: FailedAttempt) => void) | undefined;
  /** The wait after a rate limit, per attempt, in milliseconds. Default: `RATE_LIMIT_BACKOFF_MS`. */
  backoffMs?: number | undefined;
}

/**
 * Makes a run, and makes it again when it failed for a reason that is not the agent's: a harness crash, a rate limit,
 * or a timeout before the harness produced any agent event. The gate is asked before each retry; once a limit is reached the
 * failed attempt stands. Every attempt is paid for in the gate, whether or not it is kept.
 * @param plan - The run to make.
 * @param options - The most retries, the gate that may stop them, and the wait after a rate limit.
 * @returns The last attempt's record, with `attempts` naming the error of each earlier one when there were any, and the
 *   number of that attempt, from 1.
 */
export async function runWithRetries(
  plan: RunPlan,
  options: RetryOptions,
): Promise<{ record: RunRecord; attempt: number }> {
  const { retries, gate, backoffMs = RATE_LIMIT_BACKOFF_MS } = options;
  const earlier: NonNullable<RunRecord["attempts"]> = [];
  for (let attempt = 1; ; attempt += 1) {
    const { record, retry, spend } = await runAttempt(plan);
    gate.add(spend);
    const error = record.error ?? "";
    const again = async (kind: RetryKind): Promise<boolean> => {
      if (attempt > retries || gate.check() !== "go") return false;
      // A crash or a timeout is tried again at once.
      const waitMs = kind === "rate limit" ? backoffMs * attempt : 0;
      options.onRetry?.({ kind, error, attempt, waitMs });
      await new Promise((resolve) => setTimeout(resolve, waitMs));
      // Time passed while it waited, and other runs may have spent the rest.
      return gate.check() === "go";
    };
    if (retry === null || !(await again(retry))) {
      return {
        record: earlier.length > 0 ? { ...record, attempts: earlier } : record,
        attempt,
      };
    }
    earlier.push({
      error,
      costUsd: spend.reported ? spend.costUsd : null,
      durationMs: record.durationMs,
    });
  }
}
