import {
  defineFailures,
  err,
  type FailureOf,
  type Failures,
  ok,
  type Result,
} from "@keel-kit/result";
import { z } from "zod";
import { type Clock, delayOf } from "./clock.ts";

export const TimeoutFailures: Failures<{ timeout: { ms: number }; aborted: {} }> = defineFailures({
  timeout: z.object({ ms: z.number() }),
  aborted: z.object({}),
});
export type TimeoutFailure = FailureOf<typeof TimeoutFailures>;
/** The failure of a wait that its signal ended: sleep's, retry's and waitForSlot's. */
export type AbortedFailure = Extract<TimeoutFailure, { kind: "aborted" }>;

export interface WaitOptions {
  readonly clock: Clock;
  readonly signal?: AbortSignal;
}

export const abortedFailure = (): AbortedFailure =>
  TimeoutFailures.make("aborted", "the wait was aborted");

/** Waits ms on the clock. `aborted` when the signal aborts first. */
export function sleep(ms: number, o: WaitOptions): Promise<Result<void, AbortedFailure>> {
  const { clock, signal } = o;
  if (signal?.aborted === true) return Promise.resolve(err(abortedFailure()));
  return new Promise((resolve) => {
    const onAbort = (): void => {
      cancel();
      resolve(err(abortedFailure()));
    };
    const cancel = clock.setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve(ok());
    }, delayOf(ms));
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Waits for p at most ms. The work is left to settle; only the wait ends: `timeout` when ms pass first,
 * `aborted` when the signal aborts first. A rejection of p reaches the caller unchanged.
 */
export function withTimeout<T>(
  p: Promise<T>,
  ms: number,
  o: WaitOptions,
): Promise<Result<T, TimeoutFailure>> {
  const { clock, signal } = o;
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (): boolean => {
      if (done) return false;
      done = true;
      cancel();
      signal?.removeEventListener("abort", onAbort);
      return true;
    };
    const onAbort = (): void => {
      if (finish()) resolve(err(abortedFailure()));
    };
    const cancel = clock.setTimeout(() => {
      if (finish()) {
        resolve(err(TimeoutFailures.make("timeout", `no result within ${ms} ms`, { ms })));
      }
    }, delayOf(ms));
    // Both handlers are attached, so a rejection after the wait ended is never unhandled.
    p.then(
      (value) => {
        if (finish()) resolve(ok(value));
      },
      (e: unknown) => {
        if (finish()) reject(e);
      },
    );
    if (signal?.aborted === true) onAbort();
    else signal?.addEventListener("abort", onAbort, { once: true });
  });
}
