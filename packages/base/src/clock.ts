import { invariant } from "@keel-kit/result";

/** Cancels a scheduled call or a running loop. Calling it twice is harmless. */
export type Cancel = () => void;

/** Time, injected. `now` is epoch milliseconds. A consumer that only reads time takes `Pick<Clock, "now">`. */
export interface Clock {
  now(): number;
  /**
   * Calls fn once, no earlier than ms from now; never synchronously. A negative or NaN delay counts as
   * 0, and Infinity never fires.
   */
  setTimeout(fn: () => void, ms: number): Cancel;
}

/** The longest delay the platform timers honour; a longer one fires at once. */
const MAX_TIMER_MS = 2_147_483_647;

/**
 * The platform's clock, usable two ways: `systemClock` is itself a Clock (its timers keep a Node process
 * alive), and `systemClock({ unref: true })` returns one whose pending timers do not.
 */
export interface SystemClock extends Clock {
  (o?: { readonly unref?: boolean }): Clock;
}

/**
 * The platform's clock: `Date.now` and the global timers. A delay longer than the platform timers allow
 * is waited out in steps, so it never fires early. Pass `systemClock` itself where a Clock is wanted, or
 * call it with `unref` so a pending timer does not keep a Node process alive; other platforms ignore it.
 */
export const systemClock: SystemClock = Object.assign(
  (o?: { readonly unref?: boolean }) => platformClock(o),
  platformClock(),
);

function platformClock(o?: { readonly unref?: boolean }): Clock {
  const unref = o?.unref === true;
  return {
    now: () => Date.now(),
    setTimeout(fn, ms) {
      const delay = delayOf(ms);
      if (delay === Number.POSITIVE_INFINITY) return () => {};
      // The handle is a number in browsers and an object in Node; it is only passed back.
      let handle: unknown;
      const arm = (wait: number): void => {
        const step = Math.min(wait, MAX_TIMER_MS);
        handle = setTimeout(() => (step < wait ? arm(wait - step) : fn()), step);
        if (unref && typeof handle === "object" && handle !== null) {
          const release: unknown = Reflect.get(handle, "unref");
          if (typeof release === "function") Reflect.apply(release, handle, []);
        }
      };
      arm(delay);
      return () => Reflect.apply(clearTimeout, undefined, [handle]);
    },
  };
}

/**
 * A negative, NaN or missing delay counts as 0, as the platform timers do. Infinity stays Infinity: a
 * timer that is never due, which both clocks schedule as nothing.
 */
export function delayOf(ms: number): number {
  return ms > 0 ? ms : 0;
}

export interface EveryOptions {
  readonly signal?: AbortSignal;
  /** Runs the first tick at once instead of after ms. */
  readonly immediate?: boolean;
  /** Receives a tick's rejection or throw. Default: rethrown asynchronously, as an uncaught error. */
  readonly onError?: (e: unknown) => void;
}

/**
 * Calls fn every ms on the given clock. Single-flight: a tick still running when the next is due is
 * skipped, never stacked. The cadence does not drift with a tick's duration. Stops on cancel or abort.
 */
export function every(
  clock: Clock,
  ms: number,
  fn: () => void | Promise<void>,
  o?: EveryOptions,
): Cancel {
  invariant(Number.isFinite(ms) && ms > 0, "every needs a positive, finite interval");
  const signal = o?.signal;
  if (signal?.aborted === true) return () => {};
  let stopped = false;
  let running = false;
  let cancelTimer: Cancel | undefined;
  const report = (e: unknown): void => {
    const onError = o?.onError;
    if (onError === undefined) return rethrowLater(e);
    try {
      onError(e);
    } catch (thrown) {
      rethrowLater(thrown);
    }
  };
  const tick = async (): Promise<void> => {
    running = true;
    try {
      await fn();
    } catch (e) {
      report(e);
    } finally {
      running = false;
    }
  };
  const arm = (): void => {
    cancelTimer = clock.setTimeout(() => {
      if (stopped) return;
      arm();
      if (!running) void tick();
    }, ms);
  };
  const cancel = (): void => {
    if (stopped) return;
    stopped = true;
    cancelTimer?.();
    signal?.removeEventListener("abort", cancel);
  };
  signal?.addEventListener("abort", cancel, { once: true });
  arm();
  if (o?.immediate === true) void tick();
  return cancel;
}

function rethrowLater(e: unknown): void {
  queueMicrotask(() => {
    throw e;
  });
}
