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
  TimeoutFailures,
  withTimeout,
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
  /**
   * Shorter than leaseMs, so a lease is renewed before it lapses. Also the default callTimeoutMs, and the
   * least lease time a claim or reap must have left when it answers for its runs to be used: store calls
   * must answer within leaseMs minus renewEveryMs.
   */
  renewEveryMs: number;
  /** How often to reap and claim when nothing wakes the runner sooner. */
  pollMs: number;
  /** The most runs handled at once. */
  concurrency: number;
  /**
   * The most `cleanupReaped` calls running at once, beside the handlers, so cleanups never take a
   * handler's place. A call whose reap was lost counts until it returns. Default: half of concurrency,
   * rounded up.
   */
  cleanupConcurrency?: number;
  /**
   * How long the runner waits for one settle or cleanup record before it writes it again, and how long
   * stop waits for its writes after the grace period. A claim or reap that answers later is still used
   * while its leases have time left. Below leaseMs. Default: renewEveryMs.
   */
  callTimeoutMs?: number;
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
   * Resolves once nothing more will be written, at most callTimeoutMs after the grace period ends,
   * whatever the store does; what it could not record by then is logged. Calling it again returns the
   * same promise. A negative graceMs is a bug: the promise rejects with an InvariantError, before a valid
   * stop and after it alike, and a runner not yet stopped keeps running.
   */
  stop(graceMs: number): Promise<void>;
  /**
   * Claimed runs in hand: handlers that have not returned, lost ones included, and runs whose outcome is
   * still being settled. At most concurrency; 0 once stop has resolved.
   */
  readonly running: number;
  /**
   * `cleanupReaped` calls running now, those whose reap was lost included. At most cleanupConcurrency;
   * 0 once stop has resolved.
   */
  readonly cleaning: number;
}

/** The most runs whose lost reap a runner remembers; past that, the one lost longest ago is forgotten. */
const LOST_REAPS_KEPT = 1_024;

/** A lease this runner holds, a claimed run's or a reap's, as this runner knows it. */
interface Hold {
  /** When this runner last knew it to be held until, on its own clock. */
  heldUntil: number;
  /** Cancels the timer that gives it up at heldUntil. */
  cancelDeadline: Cancel;
  /** No longer held here: the store left it out of a renewal, its deadline passed, or it was given up. */
  gone: boolean;
  /** Wakes the writes waiting on this hold. */
  readonly wakers: Set<() => void>;
}

interface Entry<P> extends Hold {
  readonly job: Leased<P>;
  readonly controller: AbortController;
  stopRequested: boolean;
  /** The lease is gone; the handler was aborted and onLost called. */
  lost: boolean;
  /** The handler returned. */
  done: boolean;
  /** Stop settles it `interrupted`; the handler's own outcome is dropped. */
  released: boolean;
  /** Its outcome is being written; the lease is renewed until that ends. */
  settling: boolean;
  /** This runner reaped the run while its handler still ran; cleaned up once the handler returns. */
  reaped: Reap<P> | undefined;
}

/** A reap this runner holds until its outcome is recorded; renewed with the claimed runs. */
interface Reap<P> extends Hold {
  readonly job: Leased<P>;
  /** The cleanup's signal; aborted when the reap is lost or stop's grace period ends. */
  readonly controller: AbortController;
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

/** A claim or reap in flight; `again` once a poll found it running and wants another when it ends. */
interface Call {
  readonly askedAt: number;
  again: boolean;
}

type Step = "reap" | "claim";

/**
 * How claims or reaps are asked for. In full while their answers come in time to be used; otherwise as
 * probes, one run each, after a backoff wait that grows with every late answer in a row.
 */
interface Pace {
  readonly step: Step;
  /** Ask for one run: no answer has come in time since the start, or since one came too late. */
  probing: boolean;
  /** Answers in a row that came too late to use or not at all; above 0 the store is too slow. */
  late: number;
  /** No probe is asked for before this time, on the runner's clock. */
  nextAt: number;
}

/** How a claim or reap call ended: its answer, no answer within leaseMs, or a throw or stop. */
type Answer<P> =
  | { readonly kind: "answered"; readonly jobs: Leased<P>[] }
  | { readonly kind: "timeout" }
  | { readonly kind: "failed" };

/**
 * How a write ended: the store took it; refused it, as no longer held; every attempt failed; or attempts
 * were still unanswered when the runner stopped waiting.
 */
type Written = "recorded" | "refused" | "failed" | "unknown";

interface WriteOptions {
  /** No attempt starts after this time, on the runner's clock. */
  readonly until: number;
  /** Told of an attempt that threw or did not answer within callTimeoutMs. */
  failed(err: unknown): void;
  /**
   * For an `unknown` write only: told once how its attempts ended once they have, unless stop resolved
   * first. A write that returned anything else is never told again.
   */
  late?(recorded: boolean): void;
}

type LostReason = "renew" | "deadline" | "settle" | "reaped";
type ReapLostReason = "renew" | "deadline" | "record";

/** The most run ids one `jobs.renew_failed` line names. */
const RENEW_IDS_LOGGED = 20;

/**
 * Runs leased work. Every pollMs, and whenever `wake` fires or a run finishes, it
 * reaps runs due for cleanup, up to the free cleanup slots, and starts `cleanupReaped` for each without
 * waiting for it; then it claims up to `concurrency` minus the runs in hand. One claim and one reap are in
 * flight at a time. A claim or reap that answers late is used while its leases, measured from before the
 * call, have more than renewEveryMs left; its other runs are left to lapse. The first claim and reap,
 * and every one after an answer that came too late or not within leaseMs, ask for one run only, the
 * next no sooner than `backoffDelay` of a policy from pollMs to leaseMs; the first answer in time
 * returns them to full at once. Every renewEveryMs it renews
 * the leases it holds, its reaps and runs whose outcome is being settled included. A run the store no
 * longer reports, or whose last confirmed lease ends before a renewal is confirmed, is lost: its signal
 * aborts, `onLost` is called and its outcome is never settled. A reap is lost by the same two rules: its
 * cleanup's signal aborts and nothing more is recorded for it. A handler that throws settles `failed`.
 *
 * A settle or cleanup record that throws or stays unanswered for callTimeoutMs is written again while the
 * lease holds; any attempt that answers true records it. A settle is tried for at most leaseMs after its
 * handler returned, since its run holds a handler slot meanwhile.
 *
 * A failed cleanup is scheduled in the store, not waited out here: after the n-th failed call the next is
 * due `backoffDelay(cleanupBackoff, n, random)` later, and the cleanup is abandoned when that is null.
 * A run reaped while its own handler still runs here is cleaned up only once that handler returns. A run
 * this runner reaps again after losing its reap, with no outcome recorded since, or while its earlier
 * call still runs, is not cleaned again at once: the lost reap is recorded as a failed call.
 */
export function runLeases<P>(o: RunLeasesOptions<P>): LeaseRunner {
  invariant(o.worker.length > 0, "runLeases needs a worker name");
  invariant(
    Number.isSafeInteger(o.concurrency) && o.concurrency >= 1,
    "concurrency is a whole number >= 1",
  );
  invariant(o.leaseMs > 0 && o.leaseMs < 2 ** 48, "leaseMs is positive and below 2^48");
  invariant(
    o.renewEveryMs > 0 && o.renewEveryMs < o.leaseMs,
    "renewEveryMs is positive and shorter than leaseMs",
  );
  invariant(Number.isFinite(o.pollMs) && o.pollMs > 0, "pollMs is a positive, finite number");
  const cleanupConcurrency = o.cleanupConcurrency ?? Math.ceil(o.concurrency / 2);
  invariant(
    Number.isSafeInteger(cleanupConcurrency) && cleanupConcurrency >= 1,
    "cleanupConcurrency is a whole number >= 1",
  );
  const callTimeoutMs = o.callTimeoutMs ?? o.renewEveryMs;
  invariant(
    callTimeoutMs > 0 && callTimeoutMs < o.leaseMs,
    "callTimeoutMs is positive and shorter than leaseMs",
  );
  // Checks the policy with base's own rules before any run depends on it; jitter "none" draws nothing.
  backoffDelay({ ...o.cleanupBackoff, jitter: "none" }, 1, o.random);
  /**
   * The wait before each probe once claims or reaps answer too late: pollMs, doubling with every late
   * answer in a row, up to one lease. With no attempt limit, it never ends in null.
   */
  const probeBackoff: BackoffPolicy = {
    baseMs: Math.min(o.pollMs, o.leaseMs),
    maxMs: o.leaseMs,
    jitter: "none",
  };
  backoffDelay(probeBackoff, 1, o.random);
  /** The longest a claim or reap may take for its runs to be used. */
  const limitMs = o.leaseMs - o.renewEveryMs;

  const { store, worker, clock } = o;
  const logger = (o.logger ?? noopLogger).child({ worker });
  /** How long after a write that threw it is made again. */
  const retryMs = Math.min(o.pollMs, callTimeoutMs);
  const running = new Map<string, Entry<P>>();
  /** Cleanup calls running now, those whose reap was lost included. */
  const pending = new Set<PendingCleanup<P>>();
  /** Writes and reaps stop waits for, each until stop's write deadline at most. */
  const inflight = new Set<Promise<unknown>>();
  /** Reaps held here whose outcome is not recorded yet: cleanups running, put off or being recorded. */
  const reaps = new Map<string, Reap<P>>();
  /**
   * Runs whose reap this runner lost by renewal or deadline, with their cleanupAttempts at the time; an
   * entry ends when this runner records an outcome for the run, or when the run comes back with more
   * failed cleanups recorded, by another worker.
   */
  const lostReaps = new Map<string, number>();
  /** Handlers' outcomes whose settle is still unanswered after their slot was freed, by run id. */
  const unconfirmed = new Map<string, HandleResult["outcome"]>();
  /** Ends every wait once stop has resolved. */
  const halted = new AbortController();
  let claiming: Call | undefined;
  let reaping: Call | undefined;
  // Both start as probes, so a first call that pays for a cold connection risks one run at most.
  const claimPace: Pace = { step: "claim", probing: true, late: 0, nextAt: 0 };
  const reapPace: Pace = { step: "reap", probing: true, late: 0, nextAt: 0 };
  let pollQueued = false;
  /** The renewal whose answer the next tick is still waiting for, with the ids it renews. */
  let renewal: { readonly ids: readonly string[] } | undefined;
  let stopping = false;
  /** The grace period of a stop is over: no handler is settled and no cleanup starts any more. */
  let closed = false;
  /** When stop's writes must be done: callTimeoutMs after the grace period ends. */
  let writeDeadline = Number.POSITIVE_INFINITY;
  let stopped: Promise<void> | undefined;
  let waiters: (() => void)[] = [];

  const drained = (): boolean => running.size === 0 && pending.size === 0;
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
  /** Waits for the tracked writes and reaps, until stop's write deadline at most. */
  const settleInflight = async (): Promise<void> => {
    for (;;) {
      const left = writeDeadline - clock.now();
      if (inflight.size === 0 || !(left > 0)) return;
      await withTimeout(Promise.allSettled(inflight), left, { clock });
    }
  };

  /** Waits until `test` holds, `until` comes, or stop resolves; woken by the hold. */
  const waitUntil = async (hold: Hold, test: () => boolean, until: number): Promise<void> => {
    while (!test() && !halted.signal.aborted) {
      const ms = until - clock.now();
      if (!(ms > 0)) return;
      const woken = Promise.withResolvers<void>();
      hold.wakers.add(woken.resolve);
      await withTimeout(woken.promise, ms, { clock, signal: halted.signal });
      hold.wakers.delete(woken.resolve);
    }
  };

  /**
   * Writes an outcome for a run held here. An attempt that throws, or has not answered within
   * callTimeoutMs, is reported and made again (after retryMs when it threw) while the run is held, before
   * `w.until` and before stop's write deadline. No attempt is given up on: one that answers true records
   * the outcome, also after a later one was refused, so a write that took effect but answered late is
   * never counted as lost. When the run is no longer held, it waits up to callTimeoutMs more for attempts
   * still unanswered.
   */
  const write = async (
    hold: Hold,
    call: () => Promise<boolean>,
    w: WriteOptions,
  ): Promise<Written> => {
    let recorded = false;
    let refused = false;
    let unanswered = 0;
    /** The write returned `unknown`: the attempts still unanswered decide, and `late` is told. */
    let undecided = false;
    let told = false;
    const tellLate = (): void => {
      if (!undecided || told || w.late === undefined || halted.signal.aborted) return;
      if (!recorded && unanswered > 0) return;
      told = true;
      w.late(recorded);
    };
    for (;;) {
      const issued = clock.now();
      const end = Math.min(hold.heldUntil, w.until, writeDeadline);
      if (hold.gone || halted.signal.aborted || !(end > issued)) break;
      let answer: { readonly held: boolean } | { readonly err: unknown } | undefined;
      unanswered += 1;
      new Promise<boolean>((resolve) => resolve(call())).then(
        (held) => {
          unanswered -= 1;
          if (held) recorded = true;
          answer = { held };
          wake(hold);
          tellLate();
        },
        (err: unknown) => {
          unanswered -= 1;
          answer = { err };
          wake(hold);
          tellLate();
        },
      );
      const waitMs = Math.min(callTimeoutMs, writeDeadline - issued);
      await waitUntil(hold, () => recorded || answer !== undefined || hold.gone, issued + waitMs);
      if (recorded) return "recorded";
      if (answer === undefined) {
        if (hold.gone || halted.signal.aborted) break;
        w.failed(TimeoutFailures.make("timeout", `no answer within ${waitMs} ms`, { ms: waitMs }));
        continue;
      }
      if ("err" in answer) {
        w.failed(answer.err);
        await waitUntil(
          hold,
          () => recorded || hold.gone,
          Math.min(clock.now() + retryMs, writeDeadline),
        );
        if (recorded) return "recorded";
        continue;
      }
      // Refused: the store no longer holds the run for this runner, unless an earlier attempt took it.
      refused = true;
      break;
    }
    if (unanswered > 0) {
      await waitUntil(
        hold,
        () => recorded || unanswered === 0,
        Math.min(clock.now() + callTimeoutMs, writeDeadline),
      );
    }
    if (recorded) return "recorded";
    if (unanswered === 0) return refused ? "refused" : "failed";
    undecided = true;
    return "unknown";
  };

  const markLost = (entry: Entry<P>, why: LostReason): void => {
    if (entry.lost || entry.released) return;
    entry.lost = true;
    entry.gone = true;
    entry.cancelDeadline();
    entry.controller.abort();
    wake(entry);
    // A run lost at its settle ran to its end, and its outcome is not recorded.
    if (why === "settle") logger.error("jobs.lease_lost", { id: entry.job.id, why });
    else logger.warn("jobs.lease_lost", { id: entry.job.id, why });
    try {
      o.onLost(entry.job);
    } catch (err) {
      logger.error("jobs.on_lost_failed", { id: entry.job.id, err });
    }
  };

  /**
   * The lease of a claimed run ended by this runner's knowledge. A run whose outcome is being settled is
   * not lost yet: the settle's answers decide. Any other run is lost.
   */
  const leaseEnded = (entry: Entry<P>, why: LostReason): void => {
    if (!entry.settling) return markLost(entry, why);
    entry.gone = true;
    entry.cancelDeadline();
    wake(entry);
  };

  /** Gives the run up at heldUntil, before the store can count its lease as lapsed. */
  const armDeadline = (entry: Entry<P>): void => {
    entry.cancelDeadline();
    entry.cancelDeadline = clock.setTimeout(
      () => leaseEnded(entry, "deadline"),
      entry.heldUntil - clock.now(),
    );
  };

  const rememberLostReap = (job: Leased<P>): void => {
    lostReaps.delete(job.id);
    lostReaps.set(job.id, job.cleanupAttempts);
    if (lostReaps.size <= LOST_REAPS_KEPT) return;
    const oldest = lostReaps.keys().next();
    if (oldest.done !== true) lostReaps.delete(oldest.value);
  };

  /**
   * Gives a reap up, once: it is no longer renewed, no record is written for it, and its cleanup's signal
   * aborts. The run is left to whoever reaps it next.
   */
  const loseReap = (reap: Reap<P>, why: ReapLostReason): void => {
    const { id } = reap.job;
    if (reaps.get(id) !== reap) return;
    reaps.delete(id);
    reap.gone = true;
    // A record the store refused leaves the run to its holder; only a lapse is counted on a re-reap.
    if (why !== "record") rememberLostReap(reap.job);
    reap.cancelDeadline();
    reap.controller.abort();
    wake(reap);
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

  /** Whether this runner still holds `reap` by its own clock; one past its deadline is given up. */
  const holds = (reap: Reap<P>): boolean => {
    if (reaps.get(reap.job.id) !== reap) return false;
    if (clock.now() < reap.heldUntil) return true;
    loseReap(reap, "deadline");
    return false;
  };

  /**
   * Writes a cleanup record for `reap` while this runner holds it, written again while it fails, with the
   * reap renewed meanwhile. True when the store took it; false when it did not, or when the reap is no
   * longer held here, by this runner's clock or by the store's answer.
   */
  const writeCleanup = (reap: Reap<P>, record: CleanupRecord): Promise<boolean> =>
    track(
      (async () => {
        const { id } = reap.job;
        const kind = record.cleaned ? "cleaned" : "schedule";
        if (!holds(reap)) return false;
        const written = await write(
          reap,
          () =>
            record.cleaned
              ? store.markCleaned(worker, id)
              : store.scheduleCleanup(worker, id, record.nextAt),
          {
            until: Number.POSITIVE_INFINITY,
            failed: (err) => logger.warn("jobs.record_cleanup_failed", { id, record: kind, err }),
            late: (recorded) => {
              if (recorded) lostReaps.delete(id);
            },
          },
        );
        if (written === "recorded") {
          lostReaps.delete(id);
          if (reaps.get(id) === reap) reaps.delete(id);
          reap.gone = true;
          reap.cancelDeadline();
          return true;
        }
        // Lost meanwhile: the run is left to whoever reaps it next.
        if (reaps.get(id) !== reap) return false;
        // Refused: the reap lapsed on the store. Otherwise no attempt got through, or none answered.
        if (written !== "refused") logger.error("jobs.cleanup_unrecorded", { id, record: kind });
        if (!closed || written === "refused") loseReap(reap, "record");
        return false;
      })(),
    );

  /** Records a failed cleanup call on the backoff, or abandons the cleanup when the policy is spent. */
  const recordFailure = async (reap: Reap<P>): Promise<void> => {
    const { id, cleanupAttempts } = reap.job;
    const failedCalls = cleanupAttempts + 1;
    const delay = backoffDelay(o.cleanupBackoff, failedCalls, o.random);
    const nextAt = delay === null ? null : clock.now() + delay;
    if (!(await writeCleanup(reap, { cleaned: false, nextAt }))) return;
    if (delay === null) logger.error("jobs.cleanup_abandoned", { id, failedCalls });
    else logger.warn("jobs.cleanup_failed", { id, failedCalls, retryInMs: delay });
  };

  /** Hands a reaped run whose cleanup was never called back to the store, due again at once. */
  const handBack = async (reap: Reap<P>): Promise<void> => {
    if (await writeCleanup(reap, { cleaned: false, nextAt: clock.now() }))
      logger.warn("jobs.cleanup_handed_back", { id: reap.job.id });
  };

  const cleanup = async (reap: Reap<P>): Promise<void> => {
    if (closed) return handBack(reap);
    // A put-off cleanup whose reap was lost meanwhile belongs to whoever reaps the run next.
    if (!holds(reap)) return;
    const { job } = reap;
    const call: PendingCleanup<P> = { reap, recorded: false };
    pending.add(call);
    let cleaned = false;
    try {
      cleaned = await o.cleanupReaped(job, { signal: reap.controller.signal });
    } catch (err) {
      logger.warn("jobs.cleanup_threw", { id: job.id, err });
    }
    pending.delete(call);
    notify();
    // A stop that ran out of grace has recorded this call already.
    if (call.recorded) return;
    call.recorded = true;
    // If the reap was lost meanwhile, writeCleanup writes nothing.
    if (!cleaned) return recordFailure(reap);
    if (await writeCleanup(reap, { cleaned: true })) logger.debug("jobs.cleaned", { id: job.id });
  };

  /**
   * Settles a handler's outcome, renewing the run meanwhile, for at most leaseMs. A settle the store
   * refused, or that never got through, counts as lost; one still unanswered when the run is no longer
   * held is decided by its answer.
   */
  const settleOutcome = (entry: Entry<P>, ended: HandleResult): Promise<void> =>
    track(
      (async () => {
        const { id } = entry.job;
        const settled = (): void => logger.debug("jobs.settled", { id, outcome: ended.outcome });
        let decided = false;
        entry.settling = true;
        const written = await write(
          entry,
          () => store.settle(worker, id, ended.outcome, ended.result),
          {
            until: clock.now() + o.leaseMs,
            failed: (err) => logger.warn("jobs.settle_failed", { id, err }),
            late: (recorded) => {
              decided = true;
              unconfirmed.delete(id);
              if (recorded) settled();
              else markLost(entry, "settle");
            },
          },
        );
        entry.settling = false;
        entry.cancelDeadline();
        if (written === "recorded") settled();
        else if (written !== "unknown") markLost(entry, "settle");
        else {
          // Not an error yet: the answer decides, or stop logs it as unrecorded if none comes first.
          logger.warn("jobs.settle_unconfirmed", { id });
          if (!decided) unconfirmed.set(id, ended.outcome);
        }
      })(),
    );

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
    if (!entry.lost && !entry.released && !closed) await settleOutcome(entry, ended);
    else entry.cancelDeadline();
    const reaped = entry.reaped;
    entry.reaped = undefined;
    if (running.get(job.id) === entry) running.delete(job.id);
    if (reaped !== undefined && !closed) void cleanup(reaped);
    notify();
    requestPoll();
  };

  /**
   * Whether runs a claim or reap asked for at `askedAt` can still be used: their lease, measured from
   * before the call, must have more than renewEveryMs left, so a renewal falls inside it.
   */
  const usable = (askedAt: number): boolean => askedAt + o.leaseMs - clock.now() > o.renewEveryMs;

  /**
   * Logs a claim or reap that took longer than callTimeoutMs or left runs to lapse. While the store is
   * known to be too slow, each probe's answer goes to debug: the change of state was logged already.
   */
  const reportLate = (
    pace: Pace,
    askedAt: number,
    used: number,
    lapsed: number,
    quiet: boolean,
  ) => {
    const ms = clock.now() - askedAt;
    if (lapsed === 0 && ms <= callTimeoutMs) return;
    const fields = { step: pace.step, ms, used, lapsed };
    if (quiet) logger.debug("jobs.answered_late", fields);
    else logger.warn("jobs.answered_late", fields);
  };

  /**
   * Moves a pace on by whether a call's answer came in time to be used. In time, the next call asks in
   * full at once. Too late, or not within leaseMs, the next call is a probe for one run, asked no sooner
   * than the probe backoff's delay for the late answers in a row. Each change between too slow and in
   * time is logged once.
   */
  const paceAnswer = (pace: Pace, askedAt: number, inTime: boolean): void => {
    const ms = clock.now() - askedAt;
    if (inTime) {
      if (pace.late > 0) logger.warn("jobs.store_in_time", { step: pace.step, ms, limitMs });
      const probed = pace.probing;
      pace.probing = false;
      pace.late = 0;
      if (probed) requestPoll();
      return;
    }
    pace.probing = true;
    pace.late += 1;
    const delay = backoffDelay(probeBackoff, pace.late, o.random);
    invariant(delay !== null, "the probe backoff has no attempt limit");
    pace.nextAt = clock.now() + delay;
    if (pace.late === 1) logger.warn("jobs.store_too_slow", { step: pace.step, ms, limitMs });
  };

  /** How many runs the next claim or reap asks for, with `free` slots: all, one probe, or none yet. */
  const askFor = (pace: Pace, free: number): number => {
    if (!pace.probing) return free;
    return clock.now() >= pace.nextAt ? Math.min(free, 1) : 0;
  };

  /**
   * Waits for a claim's or reap's answer as long as its leases could be of use, leaseMs, or until stop
   * resolves. A later answer is only logged.
   */
  const answerOf = async (
    pace: Pace,
    askedAt: number,
    call: () => Promise<Leased<P>[]>,
  ): Promise<Answer<P>> => {
    const { step } = pace;
    try {
      const answer = new Promise<Leased<P>[]>((resolve) => resolve(call()));
      const waited = await withTimeout(answer, o.leaseMs, { clock, signal: halted.signal });
      if (waited.ok) return { kind: "answered", jobs: waited.value };
      if (waited.error.kind !== "timeout") return { kind: "failed" };
      // Once the store is known to be too slow, a probe that times out was logged by the change of state.
      if (pace.late > 0) logger.debug("jobs.poll_failed", { step, err: waited.error });
      else logger.error("jobs.poll_failed", { step, err: waited.error });
      void answer.then((late) => {
        if (late.length > 0) reportLate(pace, askedAt, 0, late.length, pace.late > 0);
      }, noop);
      return { kind: "timeout" };
    } catch (err) {
      logger.error("jobs.poll_failed", { step, err });
      return { kind: "failed" };
    }
  };

  /** Ends a claim or reap call: moves its pace on, and returns the runs to adopt, which may be none. */
  const ended = (pace: Pace, askedAt: number, answer: Answer<P>): Leased<P>[] => {
    // A call that threw or was cut short by stop says nothing about the store's speed.
    if (answer.kind === "failed") return [];
    paceAnswer(pace, askedAt, answer.kind === "answered" && usable(askedAt));
    return answer.kind === "answered" ? answer.jobs : [];
  };

  const startClaim = (limit: number): void => {
    const call: Call = { askedAt: clock.now(), again: false };
    claiming = call;
    void answerOf(claimPace, call.askedAt, () => store.claim(worker, limit, o.leaseMs)).then(
      (answer) => {
        claiming = undefined;
        const jobs = ended(claimPace, call.askedAt, answer);
        if (jobs.length > 0) adoptClaimed(call.askedAt, jobs);
        if (call.again) requestPoll();
      },
    );
  };

  const adoptClaimed = (askedAt: number, jobs: Leased<P>[]): void => {
    if (stopping) {
      // Stopped while the claim was in flight: the lease lapses and the run is reaped elsewhere.
      for (const job of jobs) logger.warn("jobs.claimed_after_stop", { id: job.id });
      return;
    }
    // Left to lapse: no handler starts. The seam cannot hand a run back, so it goes to cleanup.
    if (!usable(askedAt)) {
      return reportLate(claimPace, askedAt, 0, jobs.length, claimPace.late > 1);
    }
    for (const job of jobs) {
      const entry: Entry<P> = {
        job,
        controller: new AbortController(),
        heldUntil: askedAt + o.leaseMs,
        cancelDeadline: noop,
        gone: false,
        wakers: new Set(),
        stopRequested: false,
        lost: false,
        done: false,
        released: false,
        settling: false,
        reaped: undefined,
      };
      running.set(job.id, entry);
      armDeadline(entry);
      void execute(entry);
    }
    reportLate(claimPace, askedAt, jobs.length, 0, false);
  };

  const startReap = (limit: number): void => {
    const call: Call = { askedAt: clock.now(), again: false };
    reaping = call;
    void track(
      answerOf(reapPace, call.askedAt, () => store.reapExpired(worker, limit, o.leaseMs)).then(
        (answer) => {
          reaping = undefined;
          const jobs = ended(reapPace, call.askedAt, answer);
          if (jobs.length > 0) adoptReaped(call.askedAt, jobs);
          if (call.again) requestPoll();
        },
      ),
    );
  };

  const adoptReaped = (askedAt: number, jobs: Leased<P>[]): void => {
    // The store hands a run out again only once its reap lapsed; a late deadline timer catches up.
    for (const job of jobs) {
      const old = reaps.get(job.id);
      if (old !== undefined) loseReap(old, "deadline");
    }
    // Left to lapse uncounted: no cleanup was called for them.
    if (!usable(askedAt)) {
      return reportLate(reapPace, askedAt, 0, jobs.length, reapPace.late > 1);
    }
    for (const job of jobs) {
      const fresh: Reap<P> = {
        job,
        heldUntil: askedAt + o.leaseMs,
        controller: new AbortController(),
        cancelDeadline: noop,
        gone: false,
        wakers: new Set(),
      };
      reaps.set(job.id, fresh);
      armReapDeadline(fresh);
      logger.info("jobs.reaped", {
        id: job.id,
        attempt: job.attempt,
        cleanupAttempts: job.cleanupAttempts,
      });
      // Stop ran out of grace while the reap was in flight: hand the runs back, so none is orphaned.
      if (closed) void handBack(fresh);
      else dispatch(fresh);
    }
    reportLate(reapPace, askedAt, jobs.length, 0, false);
  };

  /** Starts the cleanup of a reaped run, puts it off behind its own handler, or counts a lost reap. */
  const dispatch = (fresh: Reap<P>): void => {
    const { id, cleanupAttempts } = fresh.job;
    const entry = running.get(id);
    // Still in hand here, its handler running or its outcome being settled: the store says it lapsed.
    if (entry !== undefined && (!entry.done || entry.settling)) markLost(entry, "reaped");
    // More failed cleanups are recorded than when this runner lost its reap: another worker took it since.
    if (lostReaps.get(id) !== cleanupAttempts) lostReaps.delete(id);
    if (lostReaps.has(id) || [...pending].some((call) => call.reap.job.id === id)) {
      // Reaped again after this runner lost its reap with nothing recorded since, or while that cleanup
      // call still runs: the lost reap counts as a failed call, so the backoff and the abandon rule apply
      // and a runner whose renewals fail cannot reap and lose the same run without end.
      if (entry !== undefined) entry.reaped = undefined;
      logger.warn("jobs.reaped_again", { id });
      void recordFailure(fresh);
      return;
    }
    if (entry !== undefined && !entry.done) {
      // Cleaned up only once its handler has returned.
      entry.reaped = fresh;
      return;
    }
    void cleanup(fresh);
  };

  /** Cleanup slots free now: cleanup calls running and cleanups put off behind a handler take one each. */
  const freeCleanupSlots = (): number => {
    let deferred = 0;
    for (const entry of running.values()) if (entry.reaped !== undefined) deferred += 1;
    return cleanupConcurrency - pending.size - deferred;
  };

  /** Polls once the current call stack is done, never inside it; requests meanwhile join that poll. */
  function requestPoll(): void {
    if (stopping || pollQueued) return;
    pollQueued = true;
    void Promise.resolve().then(poll);
  }

  function poll(): void {
    pollQueued = false;
    if (stopping) return;
    if (reaping !== undefined) reaping.again = true;
    else {
      const limit = askFor(reapPace, freeCleanupSlots());
      if (limit > 0) startReap(limit);
    }
    if (claiming !== undefined) claiming.again = true;
    else {
      const limit = askFor(claimPace, o.concurrency - running.size);
      if (limit > 0) startClaim(limit);
    }
  }

  /** Whether a claimed run is renewed: its handler runs and it is not lost, or its outcome is settling. */
  const renewable = (e: Entry<P>): boolean =>
    !e.lost && !e.gone && (e.settling || (!e.done && !e.released));

  /**
   * Logs a failed renewal with the leases it was for: the runs and reaps at risk. One that threw is an
   * error; one still unanswered at the next tick is a warning, since its answer still counts if it comes.
   */
  const renewFailed = (ids: readonly string[], err: unknown, unanswered: boolean): void => {
    const fields = { held: ids.length, ids: ids.slice(0, RENEW_IDS_LOGGED), err };
    if (unanswered) logger.warn("jobs.renew_failed", fields);
    else logger.error("jobs.renew_failed", fields);
  };

  const renewTick = (): void => {
    if (renewal !== undefined) {
      // Unanswered by the next tick: it counts as failed, and this tick renews afresh. Its answer is
      // still used if it comes.
      const { ids } = renewal;
      renewal = undefined;
      renewFailed(
        ids,
        TimeoutFailures.make("timeout", "no answer by the next renewal tick", {
          ms: o.renewEveryMs,
        }),
        true,
      );
    }
    const held = [...running.values()].filter(renewable);
    const heldReaps = [...reaps.values()];
    if (held.length === 0 && heldReaps.length === 0) return;
    const ids = [...new Set([...held.map((e) => e.job.id), ...heldReaps.map((r) => r.job.id)])];
    // The deadline counts from before the call, so it never lies past the lease the store grants.
    const until = clock.now() + o.leaseMs;
    const mine = { ids };
    renewal = mine;
    new Promise<Map<string, { stopRequested: boolean }>>((resolve) =>
      resolve(store.renew(worker, ids, o.leaseMs)),
    ).then(
      (map) => {
        if (halted.signal.aborted) return;
        if (renewal === mine) renewal = undefined;
        for (const sent of heldReaps) {
          // Recorded, or reaped anew, while the renewal was in flight.
          if (reaps.get(sent.job.id) !== sent) continue;
          if (!map.has(sent.job.id)) {
            loseReap(sent, "renew");
            continue;
          }
          if (until <= sent.heldUntil) continue;
          sent.heldUntil = until;
          armReapDeadline(sent);
        }
        for (const entry of held) {
          if (!renewable(entry)) continue;
          const state = map.get(entry.job.id);
          if (state === undefined) {
            leaseEnded(entry, "renew");
            continue;
          }
          if (state.stopRequested) entry.stopRequested = true;
          if (until <= entry.heldUntil) continue;
          entry.heldUntil = until;
          armDeadline(entry);
        }
      },
      (err: unknown) => {
        if (halted.signal.aborted || renewal !== mine) return;
        renewal = undefined;
        renewFailed(ids, err, false);
      },
    );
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
        // Every write waits at most until this deadline, and none is made after it.
        writeDeadline = clock.now() + callTimeoutMs;
        const left = [...running.values()].filter((e) => !e.done && !e.lost);
        for (const entry of left) {
          const { id } = entry.job;
          entry.released = true;
          entry.settling = true;
          entry.controller.abort();
          void track(
            write(entry, () => store.settle(worker, id, "interrupted"), {
              until: Number.POSITIVE_INFINITY,
              failed: (err) => logger.warn("jobs.settle_failed", { id, err }),
            }).then((written) => {
              entry.settling = false;
              entry.cancelDeadline();
              // Its lease lapses and the run is reaped like any other.
              if (written !== "recorded") {
                logger.error("jobs.settle_unrecorded", { id, outcome: "interrupted", written });
              }
            }),
          );
        }
        // A cleanup call still running is told to stop and recorded as failed, so whoever reaps the run
        // next retries it; one whose reap was lost is left to the next reaper unrecorded.
        for (const call of pending) {
          call.recorded = true;
          call.reap.controller.abort();
          void recordFailure(call.reap);
        }
        pending.clear();
        // A lost run whose handler still runs had its cleanup put off: hand it back, due at once.
        for (const entry of running.values()) {
          if (entry.reaped === undefined) continue;
          void handBack(entry.reaped);
          entry.reaped = undefined;
        }
        await settleInflight();
        cancelRenew();
        renewal = undefined;
        // Every wait ends now; the writes still in flight log what they could not record.
        halted.abort();
        await Promise.allSettled(inflight);
        for (const [id, outcome] of unconfirmed) {
          logger.error("jobs.settle_unrecorded", { id, outcome, written: "unknown" });
        }
        unconfirmed.clear();
        for (const entry of running.values()) entry.cancelDeadline();
        for (const held of reaps.values()) held.cancelDeadline();
        running.clear();
        reaps.clear();
        lostReaps.clear();
        logger.info("jobs.stopped", { interrupted: left.length });
      })();
      return stopped;
    },
    get running() {
      return running.size;
    },
    get cleaning() {
      return pending.size;
    },
  };
}

function noop(): void {}

function wake(hold: Hold): void {
  for (const resolve of hold.wakers) resolve();
}
