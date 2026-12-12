// The LeaseStore seam: leased runs that a worker claims, renews and settles, and that a reaper cleans up
// after their lease lapsed or they were interrupted.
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
  /** Claims of this run so far, this one included: 1 on the first claim. */
  attempt: number;
  /** Cleanup calls that failed so far, each recorded by scheduleCleanup. 0 on the first reap. */
  cleanupAttempts: number;
  payload: P;
  /** When the lease lapses, epoch ms on the store's clock. */
  leaseUntil: number;
}

/**
 * Where leased runs live. A run is held by one worker from its claim until its lease lapses or it is
 * settled; "held" means leased to that worker with `leaseUntil` still in the future.
 */
export interface LeaseStore<P = Json> {
  /**
   * Leases up to `limit` queued runs to `worker` for `leaseMs`, adding 1 to each run's attempt.
   * Concurrent claims never hand out the same run. Fairness across tenants and caps live in here.
   */
  claim(worker: string, limit: number, leaseMs: number): Promise<Leased<P>[]>;
  /**
   * Extends the lease of each run `worker` still holds to `leaseMs` from now. The map holds exactly
   * those runs, with whether a stop was requested; a run absent from it is lost.
   */
  renew(
    worker: string,
    ids: readonly string[],
    leaseMs: number,
  ): Promise<Map<string, { stopRequested: boolean }>>;
  /**
   * Ends a run `worker` still holds with an outcome and an optional result; false when it no longer
   * holds it. `interrupted` makes the run due for cleanup at once.
   */
  settle(worker: string, id: string, outcome: LeaseOutcome, result?: Json): Promise<boolean>;
  /**
   * Takes up to `limit` runs due for cleanup: those whose lease lapsed, those settled `interrupted`,
   * and those whose scheduled cleanup time has come. Each is handed out once per due time.
   */
  reapExpired(limit: number): Promise<Leased<P>[]>;
  /**
   * Records a failed cleanup of a reaped run: it is due again at `nextAt`, with cleanupAttempts one
   * higher. `null` abandons its cleanup; it is never reaped again.
   */
  scheduleCleanup(id: string, nextAt: number | null): Promise<void>;
}

/** What a handler gets with its run. */
export interface JobContext {
  /** Aborted when the lease is lost, or when the run outlasts the grace period of a stop. */
  signal: AbortSignal;
  /** True once a stop of this run was requested; the handler ends it and returns `stopped`. */
  stopRequested(): boolean;
  attempt: number;
}
