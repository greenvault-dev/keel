// The leased-run runner: claims runs from a LeaseStore, renews their leases while handlers work, settles
// them, and cleans up runs whose lease lapsed on a persisted backoff schedule.
import {
  type BackoffPolicy,
  backoffDelay,
  type Cancel,
  type Clock,
  every,
  type Json,
  type Random,
} from "@keel-kit/base";
import { type Logger, noopLogger } from "@keel-kit/log";
import { InvariantError, invariant } from "@keel-kit/result/invariant";
import type { CleanupContext, JobContext, Leased, LeaseOutcome, LeaseStore } from "./leases.ts";

/** What a handler returns: how the run ended, and an optional result to store with it. */
export interface HandleResult {
  outcome: Exclude<LeaseOutcome, "interrupted">;
  result?: Json;
}

export interface RunLeasesOptions<P> {
  store: LeaseStore<P>;
  /** This runner's name in the store; unique per running process. */
  worker: string;
  leaseMs: number;
  /** Shorter than leaseMs, so a lease is renewed before it lapses. */
  renewEveryMs: number;
  /** How often to reap and claim when nothing wakes the runner sooner. */
  pollMs: number;
  /** The most runs handled at once. */
  concurrency: number;
  clock: Clock;
  random: Random;
  /** Subscribes to a hint that work arrived, such as a listener channel; the runner polls at once. */
  wake?(fn: () => void): Cancel;
  handle(job: Leased<P>, ctx: JobContext): Promise<HandleResult>;
  /** Told when a run's lease is lost while or after its handler ran; the run's signal is aborted. */
  onLost(job: Leased<P>): void;
  /**
   * Cleans up after a run whose lease lapsed or that was interrupted; true when done, which the runner
   * records with markCleaned. The run is never claimed again: to retry its work, enqueue a new run here.
   * The signal aborts when the reap is lost or stop's grace period ends; the cleanup should then stop.
   */
  cleanupReaped(job: Leased<P>, ctx: CleanupContext): Promise<boolean>;
  /** The delay after each failed cleanup; `maxAttempts` counts every cleanup call, the first included. */
  cleanupBackoff: BackoffPolicy;
  logger?: Logger;
}

export interface LeaseRunner {
  /**
   * Stops claiming, waits up to graceMs for running handlers and cleanups, then aborts the rest and
   * settles them `interrupted`, and records every cleanup that has not finished so it is retried.
   * Resolves once nothing more will be written; calling it again returns the same promise. A negative
   * graceMs is a bug: the promise rejects with an InvariantError, before a valid stop and after it alike,
   * and a runner not yet stopped keeps running.
   */
  stop(graceMs: number): Promise<void>;
  /** Handlers running now, lost ones whose handler has not returned included. */
  readonly running: number;
}

interface Entry<P> {
  readonly job: Leased<P>;
  readonly controller: AbortController;
  /** When this runner last knew the lease to be held until, on its own clock. */
  heldUntil: number;
  /** Cancels the timer that gives the run up at heldUntil. */
  cancelDeadline: Cancel;
  stopRequested: boolean;
  /** The lease is gone; the handler was aborted and onLost called. */
  lost: boolean;
  /** The handler returned; its settle is in flight or done. */
  done: boolean;
  /** Stop settled it `interrupted`; the handler's own outcome is dropped. */
  released: boolean;
  /** This runner reaped the run while its handler still ran; cleaned up once the handler returns. */
  reaped: Leased<P> | undefined;
}

/** A reap this runner holds until its outcome is recorded; renewed with the claimed runs. */
interface Reap<P> {
  readonly job: Leased<P>;
  /** When this runner last knew the reap to be held until, on its own clock. */
  heldUntil: number;
  /** The cleanup's signal; aborted when the reap is lost or stop's grace period ends. */
  readonly controller: AbortController;
  /** Cancels the timer that gives the reap up at heldUntil. */
  cancelDeadline: Cancel;
}

/** How a reaped run's cleanup ended, as it is written to the store. */
type CleanupRecord =
  | { readonly cleaned: true }
  | { readonly cleaned: false; readonly nextAt: number | null };

/** A cleanup call in flight; `recorded` once its outcome, or stop on its behalf, has been handled. */
interface PendingCleanup<P> {
  readonly reap: Reap<P>;
  recorded: boolean;
}

type LostReason = "renew" | "deadline" | "settle" | "reaped";
type ReapLostReason = "renew" | "deadline" | "record";

/**
 * Runs leased work. Every pollMs, and whenever `wake` fires or a run finishes, it first reaps runs due
 * for cleanup and calls `cleanupReaped` for each, then claims up to `concurrency` minus the runs in
 * hand. Every renewEveryMs it renews the leases it holds, its reaps included, so no other worker reaps a
 * run whose cleanup is still running here. A successful cleanup is recorded with `markCleaned`. A run the
 * store no longer reports, or whose last confirmed lease ends before a renewal is confirmed, is lost: its
 * signal aborts, `onLost` is called and its outcome is never settled. A reap is lost by the same two
 * rules: its cleanup's signal aborts and nothing more is recorded for it. A handler that throws settles
 * `failed`.
 *
 * A failed cleanup is scheduled in the store, not waited out here: after the n-th failed call the next is
 * due `backoffDelay(cleanupBackoff, n, random)` later, and the cleanup is abandoned when that is null.
 * A run reaped while its own handler still runs here is cleaned up only once that handler returns.
 */
export function runLeases<P>(o: RunLeasesOptions<P>): LeaseRunner {
  invariant(o.worker.length > 0, "runLeases needs a worker name");
  invariant(
    Number.isSafeInteger(o.concurrency) && o.concurrency >= 1,
    "concurrency is a whole number >= 1",
  );
  invariant(Number.isFinite(o.leaseMs) && o.leaseMs > 0, "leaseMs is a positive, finite number");
  invariant(
    o.renewEveryMs > 0 && o.renewEveryMs < o.leaseMs,
    "renewEveryMs is positive and shorter than leaseMs",
  );
  invariant(Number.isFinite(o.pollMs) && o.pollMs > 0, "pollMs is a positive, finite number");
  // Checks the policy with base's own rules before any run depends on it; jitter "none" draws nothing.
  backoffDelay({ ...o.cleanupBackoff, jitter: "none" }, 1, o.random);

  const { store, worker, clock } = o;
  const logger = (o.logger ?? noopLogger).child({ worker });
  const running = new Map<string, Entry<P>>();
  const pending = new Set<PendingCleanup<P>>();
  /** Store calls stop must see finish before it resolves. */
  const inflight = new Set<Promise<unknown>>();
  /** Reaps held here whose outcome is not recorded yet: cleanups running, put off or unrecorded. */
  const reaps = new Map<string, Reap<P>>();
  /** Cleanup records whose write failed, retried on the next poll and once more on stop. */
  const unrecorded = new Map<string, CleanupRecord>();
  let polling: Promise<void> | undefined;
  let again = false;
  let renewing = false;
  let stopping = false;
  /** The grace period of a stop is over: no handler is settled and no cleanup starts any more. */
  let closed = false;
  let stopped: Promise<void> | undefined;
  let waiters: (() => void)[] = [];

  const drained = (): boolean => polling === undefined && running.size === 0;
  const notify = (): void => {
    if (!drained()) return;
    const ready = waiters;
    waiters = [];
    for (const resolve of ready) resolve();
  };
  const whenDrained = (): Promise<void> =>
    drained() ? Promise.resolve() : new Promise((resolve) => waiters.push(resolve));

  const track = <T>(p: Promise<T>): Promise<T> => {
    inflight.add(p);
    const forget = (): void => {
      inflight.delete(p);
    };
    p.then(forget, forget);
    return p;
  };
  const settleInflight = async (): Promise<void> => {
    while (inflight.size > 0) await Promise.allSettled(inflight);
  };

  const markLost = (entry: Entry<P>, why: LostReason): void => {
    if (entry.lost || entry.released) return;
    entry.lost = true;
    entry.cancelDeadline();
    entry.controller.abort();
    logger.warn("jobs.lease_lost", { id: entry.job.id, why });
    try {
      o.onLost(entry.job);
    } catch (err) {
      logger.error("jobs.on_lost_failed", { id: entry.job.id, err });
    }
  };

  /** Gives the run up at heldUntil, before the store can count its lease as lapsed. */
  const armDeadline = (entry: Entry<P>): void => {
    entry.cancelDeadline();
    entry.cancelDeadline = clock.setTimeout(
      () => markLost(entry, "deadline"),
      entry.heldUntil - clock.now(),
    );
  };

  /**
   * Gives a reap up, once: it is no longer renewed, no record is written for it, and its cleanup's signal
   * aborts. The run is left to whoever reaps it next.
   */
  const loseReap = (reap: Reap<P>, why: ReapLostReason): void => {
    const { id } = reap.job;
    if (reaps.get(id) !== reap) return;
    reaps.delete(id);
    unrecorded.delete(id);
    reap.cancelDeadline();
    reap.controller.abort();
    logger.warn("jobs.reap_lost", { id, why });
  };

  /** Gives the reap up at heldUntil, before the store can count it as lapsed. */
  const armReapDeadline = (reap: Reap<P>): void => {
    reap.cancelDeadline();
    reap.cancelDeadline = clock.setTimeout(
      () => loseReap(reap, "deadline"),
      reap.heldUntil - clock.now(),
    );
  };

  /** The reap of `id` while this runner holds it by its own clock; one past its deadline is given up. */
  const heldReap = (id: string): Reap<P> | undefined => {
    const reap = reaps.get(id);
    if (reap === undefined || clock.now() < reap.heldUntil) return reap;
    loseReap(reap, "deadline");
    return undefined;
  };

  /**
   * Writes a cleanup record while this runner holds the reap. A failed write is kept and retried, and the
   * reap stays renewed meanwhile. True when the store took it; false when the write failed, or when the
   * reap is no longer held here, by this runner's clock or by the store's answer.
   */
  const writeCleanup = (id: string, record: CleanupRecord): Promise<boolean> => {
    if (heldReap(id) === undefined) {
      unrecorded.delete(id);
      return Promise.resolve(false);
    }
    return track(
      (async () => {
        try {
          const held = record.cleaned
            ? await store.markCleaned(worker, id)
            : await store.scheduleCleanup(worker, id, record.nextAt);
          unrecorded.delete(id);
          const reap = reaps.get(id);
          if (reap === undefined) return held;
          if (held) {
            reap.cancelDeadline();
            reaps.delete(id);
          } else loseReap(reap, "record");
          return held;
        } catch (err) {
          logger.error("jobs.record_cleanup_failed", {
            id,
            record: record.cleaned ? "cleaned" : "schedule",
            err,
          });
          // Kept only while the reap is: one lost meanwhile is left to the next reaper.
          if (reaps.has(id)) unrecorded.set(id, record);
          return false;
        }
      })(),
    );
  };

  const flushUnrecorded = async (): Promise<void> => {
    await Promise.all([...unrecorded].map(([id, record]) => writeCleanup(id, record)));
  };

  /** Records a failed cleanup call on the backoff, or abandons the cleanup when the policy is spent. */
  const recordFailure = async (job: Leased<P>): Promise<void> => {
    const failedCalls = job.cleanupAttempts + 1;
    const delay = backoffDelay(o.cleanupBackoff, failedCalls, o.random);
    const nextAt = delay === null ? null : clock.now() + delay;
    if (!(await writeCleanup(job.id, { cleaned: false, nextAt }))) return;
    if (delay === null) logger.error("jobs.cleanup_abandoned", { id: job.id, failedCalls });
    else logger.warn("jobs.cleanup_failed", { id: job.id, failedCalls, retryInMs: delay });
  };

  /** Hands a reaped run whose cleanup was never called back to the store, due again at once. */
  const handBack = async (job: Leased<P>): Promise<void> => {
    if (await writeCleanup(job.id, { cleaned: false, nextAt: clock.now() }))
      logger.warn("jobs.cleanup_handed_back", { id: job.id });
  };

  const cleanup = async (job: Leased<P>): Promise<void> => {
    if (closed) return handBack(job);
    // A put-off cleanup whose reap was lost meanwhile belongs to whoever reaps the run next.
    const reap = heldReap(job.id);
    if (reap === undefined) return;
    const call: PendingCleanup<P> = { reap, recorded: false };
    pending.add(call);
    let cleaned = false;
    try {
      cleaned = await o.cleanupReaped(job, { signal: reap.controller.signal });
    } catch (err) {
      logger.warn("jobs.cleanup_threw", { id: job.id, err });
    }
    // A stop that ran out of grace has recorded this call already.
    if (call.recorded) return;
    call.recorded = true;
    pending.delete(call);
    // If the reap was lost meanwhile, writeCleanup writes nothing, unless this runner reaped the run again.
    if (!cleaned) return recordFailure(job);
    if (await writeCleanup(job.id, { cleaned: true })) logger.debug("jobs.cleaned", { id: job.id });
  };

  const execute = async (entry: Entry<P>): Promise<void> => {
    const { job } = entry;
    const ctx: JobContext = {
      signal: entry.controller.signal,
      stopRequested: () => entry.stopRequested,
      attempt: job.attempt,
    };
    let ended: HandleResult;
    try {
      ended = await o.handle(job, ctx);
    } catch (err) {
      logger.error("jobs.job_failed", { id: job.id, err });
      ended = { outcome: "failed" };
    }
    entry.done = true;
    entry.cancelDeadline();
    if (!entry.lost && !entry.released && !closed) {
      try {
        const held = await track(store.settle(worker, job.id, ended.outcome, ended.result));
        if (held) logger.debug("jobs.settled", { id: job.id, outcome: ended.outcome });
        else markLost(entry, "settle");
      } catch (err) {
        // The outcome may or may not be stored; the run is no longer renewed, so it is given up.
        logger.error("jobs.settle_failed", { id: job.id, err });
        markLost(entry, "settle");
      }
    }
    const reaped = entry.reaped;
    if (reaped !== undefined && !closed) {
      entry.reaped = undefined;
      await cleanup(reaped);
    }
    if (running.get(job.id) === entry) running.delete(job.id);
    notify();
    requestPoll();
  };

  const reap = (): Promise<Leased<P>[]> =>
    track(
      (async () => {
        let reaped: Leased<P>[] = [];
        const askedAt = clock.now();
        try {
          reaped = await store.reapExpired(worker, o.concurrency, o.leaseMs);
        } catch (err) {
          logger.error("jobs.poll_failed", { step: "reap", err });
        }
        for (const job of reaped) {
          // The store hands a run out again only once its reap lapsed; a late deadline timer catches up.
          const old = reaps.get(job.id);
          if (old !== undefined) loseReap(old, "deadline");
          const held: Reap<P> = {
            job,
            heldUntil: askedAt + o.leaseMs,
            controller: new AbortController(),
            cancelDeadline: noop,
          };
          reaps.set(job.id, held);
          armReapDeadline(held);
        }
        if (!closed) return reaped;
        // Stop ran out of grace while the reap was in flight: hand the runs back, so none is orphaned.
        await Promise.all(reaped.map(handBack));
        return [];
      })(),
    );

  const poll = async (): Promise<void> => {
    if (unrecorded.size > 0) await flushUnrecorded();
    const reaped = await reap();
    const cleanups: Promise<void>[] = [];
    const cleaning = new Set([...pending].map((call) => call.reap.job.id));
    for (const job of reaped) {
      // Reaped again after this runner's own reap was lost: a cleanup call still running here goes on,
      // and its outcome is recorded for the new reap, so this runner never runs two cleanups of one run.
      if (cleaning.has(job.id) || unrecorded.has(job.id)) continue;
      const entry = running.get(job.id);
      if (entry !== undefined && !entry.done) {
        // Still in hand here: give it up now and clean up only once its handler has returned.
        markLost(entry, "reaped");
        entry.reaped = job;
        continue;
      }
      cleanups.push(cleanup(job));
    }
    await Promise.all(cleanups);
    if (stopping) return;
    const free = o.concurrency - running.size;
    if (free <= 0) return;
    const askedAt = clock.now();
    let claimed: Leased<P>[];
    try {
      claimed = await store.claim(worker, free, o.leaseMs);
    } catch (err) {
      logger.error("jobs.poll_failed", { step: "claim", err });
      return;
    }
    for (const job of claimed) {
      if (closed) {
        // Stopped while the claim was in flight: the lease lapses and the run is reaped elsewhere.
        logger.warn("jobs.claimed_after_stop", { id: job.id });
        continue;
      }
      const entry: Entry<P> = {
        job,
        controller: new AbortController(),
        heldUntil: askedAt + o.leaseMs,
        cancelDeadline: noop,
        stopRequested: false,
        lost: false,
        done: false,
        released: false,
        reaped: undefined,
      };
      running.set(job.id, entry);
      armDeadline(entry);
      void execute(entry);
    }
  };

  function requestPoll(): void {
    if (stopping) return;
    if (polling !== undefined) {
      again = true;
      return;
    }
    const more = (): boolean => again && !stopping;
    const run = (async () => {
      do {
        again = false;
        await poll();
      } while (more());
    })().finally(() => {
      polling = undefined;
      notify();
    });
    polling = run;
  }

  const renewTick = (): void => {
    if (renewing) return;
    const held = [...running.values()].filter((e) => !e.lost && !e.released && !e.done);
    const heldReaps = [...reaps.values()];
    if (held.length === 0 && heldReaps.length === 0) return;
    const ids = new Set([...held.map((e) => e.job.id), ...heldReaps.map((r) => r.job.id)]);
    // The deadline counts from before the call, so it never lies past the lease the store grants.
    const now = clock.now();
    renewing = true;
    store
      .renew(worker, [...ids], o.leaseMs)
      .then(
        (map) => {
          for (const sent of heldReaps) {
            // Recorded, or reaped anew, while the renewal was in flight.
            if (reaps.get(sent.job.id) !== sent) continue;
            if (!map.has(sent.job.id)) {
              loseReap(sent, "renew");
              continue;
            }
            sent.heldUntil = now + o.leaseMs;
            armReapDeadline(sent);
          }
          for (const entry of held) {
            if (entry.lost || entry.released || entry.done) continue;
            const state = map.get(entry.job.id);
            if (state === undefined) {
              markLost(entry, "renew");
              continue;
            }
            entry.heldUntil = now + o.leaseMs;
            armDeadline(entry);
            if (state.stopRequested) entry.stopRequested = true;
          }
        },
        (err: unknown) => logger.error("jobs.renew_failed", { err }),
      )
      .finally(() => {
        renewing = false;
      });
  };

  const cancelRenew = every(clock, o.renewEveryMs, renewTick);
  const cancelPoll = every(clock, o.pollMs, requestPoll, { immediate: true });
  const cancelWake = o.wake?.(() => requestPoll());

  return {
    stop(graceMs) {
      // A rejection, not a throw: a caller chaining on the promise sees the bug, before and after a stop.
      if (!(graceMs >= 0)) return Promise.reject(new InvariantError("graceMs is a number >= 0"));
      if (stopped !== undefined) return stopped;
      stopping = true;
      cancelPoll();
      cancelWake?.();
      stopped = (async () => {
        if (!drained()) {
          let cancelGrace: Cancel = noop;
          const graceOver = new Promise<void>((resolve) => {
            cancelGrace = clock.setTimeout(resolve, graceMs);
          });
          await Promise.race([whenDrained(), graceOver]);
          cancelGrace();
        }
        closed = true;
        const left = [...running.values()].filter((e) => !e.done && !e.lost);
        for (const entry of left) {
          entry.released = true;
          entry.cancelDeadline();
          entry.controller.abort();
          void track(
            store.settle(worker, entry.job.id, "interrupted").catch((err: unknown) => {
              logger.error("jobs.settle_failed", { id: entry.job.id, err });
            }),
          );
        }
        // A cleanup call still running is told to stop and recorded as failed, so whoever reaps the run
        // next retries it; one whose reap was lost is left to the next reaper unrecorded.
        for (const call of pending) {
          call.recorded = true;
          call.reap.controller.abort();
          void recordFailure(call.reap.job);
        }
        pending.clear();
        // A lost run whose handler still runs had its cleanup put off: hand it back, due at once.
        for (const entry of running.values()) {
          if (entry.reaped === undefined) continue;
          void handBack(entry.reaped);
          entry.reaped = undefined;
        }
        await settleInflight();
        if (unrecorded.size > 0) {
          await flushUnrecorded();
          await settleInflight();
          for (const id of unrecorded.keys()) logger.error("jobs.cleanup_unrecorded", { id });
          unrecorded.clear();
        }
        cancelRenew();
        for (const entry of running.values()) entry.cancelDeadline();
        for (const held of reaps.values()) held.cancelDeadline();
        running.clear();
        reaps.clear();
        logger.info("jobs.stopped", { interrupted: left.length });
      })();
      return stopped;
    },
    get running() {
      return running.size;
    },
  };
}

function noop(): void {}
