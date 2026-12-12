// The cron-slot ticker: one pass at a time on base's every, with a liveness beat after each completed pass.
import { type Clock, every } from "@keel-kit/base";
import { type Logger, noopLogger } from "@keel-kit/log";

export interface TickerOptions {
  /** The interval between passes. Keep it shorter than the lookback the tick uses. */
  everyMs: number;
  clock: Clock;
  /** One pass: fires the due slots, idempotently, and resolves with how many it fired. */
  tick(nowMs: number): Promise<number>;
  /** Proof of life, run only after a pass that completed. */
  beat?(nowMs: number): Promise<void>;
  logger?: Logger;
}

export interface Ticker {
  /** Stops the cadence and resolves once the pass in flight, if any, has ended. */
  stop(): Promise<void>;
  /**
   * Runs a pass now, or joins the one in flight, and resolves with its count. It rejects with what the
   * tick or the beat threw. After stop it runs nothing and resolves with `{ fired: 0 }`.
   */
  runNow(): Promise<{ fired: number }>;
}

/**
 * Runs `tick` at once and then every `everyMs` on the clock. A pass that falls due while the last one
 * still runs is skipped, never stacked. `beat` runs after a pass that resolved, never after one that
 * failed. A failed pass or beat is logged and the cadence continues.
 */
export function startTicker(o: TickerOptions): Ticker {
  const logger = o.logger ?? noopLogger;
  let inflight: Promise<{ fired: number }> | undefined;
  let stopped = false;

  const pass = async (): Promise<{ fired: number }> => {
    let fired: number;
    try {
      fired = await o.tick(o.clock.now());
    } catch (err) {
      logger.error("jobs.tick_failed", { err });
      throw err;
    }
    logger.debug("jobs.tick", { fired });
    if (o.beat !== undefined) {
      try {
        await o.beat(o.clock.now());
      } catch (err) {
        logger.error("jobs.beat_failed", { err });
        throw err;
      }
    }
    return { fired };
  };

  const start = (): Promise<{ fired: number }> => {
    const run = pass().finally(() => {
      if (inflight === run) inflight = undefined;
    });
    inflight = run;
    return run;
  };

  // The cadence hands over at once, so single flight is decided here for runNow and ticks alike.
  const cancel = every(
    o.clock,
    o.everyMs,
    () => {
      if (inflight !== undefined) {
        logger.debug("jobs.tick_skipped");
        return;
      }
      start().catch(noop); // logged inside the pass
    },
    { immediate: true },
  );

  return {
    async stop() {
      if (!stopped) {
        stopped = true;
        cancel();
      }
      const current = inflight;
      if (current !== undefined) await current.then(noop, noop);
    },
    runNow() {
      if (stopped) return Promise.resolve({ fired: 0 });
      return inflight ?? start();
    },
  };
}

function noop(): void {}
