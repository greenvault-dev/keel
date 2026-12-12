import { err, type FailureBase, invariant, type Result } from "@keel-kit/result";
import { type BackoffPolicy, backoffDelay, checkBackoffPolicy } from "./backoff.ts";
import type { Clock } from "./clock.ts";
import type { Random } from "./random.ts";
import { type AbortedFailure, abortedFailure, sleep } from "./timeout.ts";

/**
 * What the hook answers for one failure: false gives up with it, true waits the policy's delay, and
 * `{ delayMs }` waits that long instead, for example a response's Retry-After.
 */
export type RetryDecision = boolean | { readonly delayMs: number };

export interface RetryOptions<E extends FailureBase> {
  /** maxAttempts counts every call, the first included. */
  readonly policy: BackoffPolicy;
  readonly clock: Clock;
  readonly random: Random;
  /** Ends a wait between calls, or the run before its first call, with `aborted`. */
  readonly signal?: AbortSignal;
  /**
   * Decides per failure whether to call again; `attempt` is the number of the call that failed
   * (1-based). A given delayMs replaces the policy's delay for that wait and is not capped by maxMs;
   * the retry still counts toward maxAttempts. Default: every failure is retried.
   */
  readonly shouldRetry?: (failure: E, attempt: number) => RetryDecision;
}

/**
 * Runs call until it succeeds, the hook gives up or the policy's maxAttempts calls are spent, and
 * returns the last result. Between calls it sleeps on the clock. A throw or rejection of call is a bug
 * and reaches the caller unchanged; an abort during a call is the call's to handle. A malformed policy
 * throws before the first call.
 */
export async function retry<T, E extends FailureBase>(
  call: (attempt: number) => Promise<Result<T, E>>,
  o: RetryOptions<E>,
): Promise<Result<T, E | AbortedFailure>> {
  const { policy, clock, random, signal } = o;
  checkBackoffPolicy(policy);
  if (signal?.aborted === true) return err(abortedFailure());
  for (let attempt = 1; ; attempt++) {
    const result = await call(attempt);
    if (result.ok) return result;
    const decision = o.shouldRetry === undefined ? true : o.shouldRetry(result.error, attempt);
    if (decision === false) return result;
    const delay = backoffDelay(policy, attempt, random);
    if (delay === null) return result;
    let wait = delay;
    if (decision !== true) {
      invariant(
        Number.isFinite(decision.delayMs) && decision.delayMs >= 0,
        "a retry delayMs is a finite number >= 0",
      );
      wait = decision.delayMs;
    }
    const slept = await sleep(wait, { clock, ...(signal === undefined ? {} : { signal }) });
    if (!slept.ok) return slept;
  }
}
