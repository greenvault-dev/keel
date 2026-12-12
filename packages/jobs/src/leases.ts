// The LeaseStore seam: leased runs that a worker claims, renews and settles, and that a reaper leases in
// turn to clean up after their lease lapsed or they were interrupted.
import type { Json } from "@keel-kit/base";

/**
 * How a leased run ended. A handler returns one of the first three; the runner settles `interrupted`
 * itself, for a run still going when its grace period on shutdown ran out.
 */
export const LEASE_OUTCOMES: readonly ["completed", "failed", "stopped", "interrupted"] = [
  "completed",
  "failed",
  "stopped",
  "interrupted",
] as const;
export type LeaseOutcome = (typeof LEASE_OUTCOMES)[number];

/** A run as a store hands it out. */
export interface Leased<P = Json> {
  id: string;
  /** The fairness tag the store's claim balances across. */
  tenant?: string;
  /**
   * Claims of this run so far, this one included: 1 on the first claim. The seam never queues a run
   * again, so this stays 1 unless a store re-queues runs by means of its own.
   */
  attempt: number;
  /** Cleanup calls that failed so far, each recorded by scheduleCleanup. 0 on the first reap. */
  cleanupAttempts: number;
  payload: P;
  /**
   * When the lease lapses, the claim's or the reap's, epoch ms on the store's clock. The runner keeps its
   * own deadline on its own clock, from before the call, and does not read this.
   */
  leaseUntil: number;
}

/**
 * Where leased runs live. A run is queued until a claim leases it to a worker. It then ends settled, or it
 * becomes due for cleanup: when its lease lapses, or at once when it is settled `interrupted`. A reap leases a
 * run due for cleanup to the reaping worker, and that worker records how the cleanup ended: cleaned,
 * due again at a later time, or abandoned. A reap whose outcome is never recorded, because its worker died,
 * lapses like a claim and the run is due for cleanup again. Cleaned, settled and abandoned are final: no
 * call hands such a run out again, and no call puts a run back in the queue.
 *
 * A run is held by one worker from its claim or reap until its lease lapses or its outcome is recorded;
 * "held" means leased to that worker with `leaseUntil` still in the future. A call on a run the worker no
 * longer holds writes nothing, also when its own lease lapsed and nobody has claimed or reaped it since.
 *
 * Take the time inside the store, as the database's clock at the moment the call is applied, not from a
 * value computed before a call that can be delayed on its way. Every call must settle, with an answer or
 * an error. A call may take effect and answer late: the runner still uses a late claim or reap while its
 * leases have time left, and writes a settle or record again when one has not answered within its
 * `callTimeoutMs`, so a write that already took effect is answered false the second time.
 */
export interface LeaseStore<P = Json> {
  /**
   * Leases up to `limit` queued runs to `worker` for `leaseMs`, adding 1 to each run's attempt.
   * Concurrent claims never hand out the same run. Fairness across tenants and caps live in here.
   */
  claim(worker: string, limit: number, leaseMs: number): Promise<Leased<P>[]>;
  /**
   * Extends the lease of each run `worker` still holds, claimed or reaped, to `leaseMs` from now, or
   * leaves it where it is when it already ends later: a renew never shortens a lease, so one delayed on
   * its way cannot move a lease back. The map holds exactly those runs, with whether a stop was
   * requested; a run absent from it is lost.
   */
  renew(
    worker: string,
    ids: readonly string[],
    leaseMs: number,
  ): Promise<Map<string, { stopRequested: boolean }>>;
  /**
   * Ends a claimed run `worker` still holds with an outcome and an optional result; false when it no
   * longer holds it, its own lease lapsed included, and for a reaped run. `interrupted` makes the run due
   * for cleanup at once.
   */
  settle(worker: string, id: string, outcome: LeaseOutcome, result?: Json): Promise<boolean>;
  /**
   * Leases up to `limit` runs due for cleanup to `worker` for `leaseMs`: those whose lease lapsed (a
   * claim's or an earlier reap's), those settled `interrupted`, and those whose scheduled cleanup time has
   * come. Concurrent reaps never hand out the same run, and a run is handed out again only once its reap
   * lapsed. Leaves attempt and cleanupAttempts as they are.
   */
  reapExpired(worker: string, limit: number, leaseMs: number): Promise<Leased<P>[]>;
  /**
   * Records a failed cleanup of a reaped run `worker` still holds: it is due again at `nextAt`, with
   * cleanupAttempts one higher. `nextAt` is epoch ms on the runner's clock, which the store compares with
   * its own, so a skew between the two moves the retry by that much. `null` abandons its cleanup; it is
   * never reaped again. False when `worker`
   * no longer holds the run, also when its own reap lapsed and nobody has reaped the run since, and
   * nothing is written.
   */
  scheduleCleanup(worker: string, id: string, nextAt: number | null): Promise<boolean>;
  /**
   * Records a successful cleanup of a reaped run `worker` still holds; it is never reaped again. False
   * when `worker` no longer holds the run, also when its own reap lapsed and nobody has reaped the run
   * since, and nothing is written.
   */
  markCleaned(worker: string, id: string): Promise<boolean>;
}

/** What a handler gets with its run. */
export interface JobContext {
  /** Aborted when the lease is lost, or when the run outlasts the grace period of a stop. */
  signal: AbortSignal;
  /** True once a stop of this run was requested; the handler ends it and returns `stopped`. */
  stopRequested(): boolean;
  attempt: number;
}

/** What a cleanup gets with its reaped run. */
export interface CleanupContext {
  /**
   * Aborted when the reap is lost (its renewal fails past its deadline, or the store no longer reports
   * it), or when the cleanup outlasts the grace period of a stop. The cleanup should then stop: its
   * outcome is no longer recorded for that reap, and the next reaper may already be cleaning the run.
   */
  signal: AbortSignal;
}
