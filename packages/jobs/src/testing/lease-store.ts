// The in-memory LeaseStore: the fake every test of leased work runs on, checked by leaseStoreContract.
import type { Clock, Json } from "@keel-kit/base";
import type { Leased, LeaseOutcome, LeaseStore } from "../leases.ts";

/** The fake store plus the two actions an app performs outside the runner. */
export interface MemoryLeaseStore<P = Json> extends LeaseStore<P> {
  /** Queues a run and returns its id. */
  enqueue(p: P, tenant?: string): string;
  /** Asks for a stop; the holder sees it on its next renew. */
  requestStop(id: string): void;
}

interface Row<P> {
  readonly id: string;
  readonly tenant: string | undefined;
  readonly payload: P;
  /** leased: claimed; cleaning: reaped and leased to a reaper; cleanup: due at cleanupAt. */
  state: "queued" | "leased" | "cleaning" | "cleanup" | "settled" | "cleaned" | "abandoned";
  worker: string | undefined;
  attempt: number;
  cleanupAttempts: number;
  leaseUntil: number;
  /** When a row in `cleanup` is next due for reaping. */
  cleanupAt: number;
  stopRequested: boolean;
  outcome: LeaseOutcome | undefined;
  result: Json | undefined;
}

/**
 * A LeaseStore in memory, on the given clock. Claims hand out queued runs in enqueue order; it has no
 * tenant fairness and no caps. Each call returns an independent store.
 */
export function memoryLeaseStore<P = Json>(o: { clock: Pick<Clock, "now"> }): MemoryLeaseStore<P> {
  const rows = new Map<string, Row<P>>();
  let next = 0;
  const now = (): number => o.clock.now();
  const held = (
    row: Row<P> | undefined,
    worker: string,
    state: "leased" | "cleaning",
  ): row is Row<P> =>
    row !== undefined && row.state === state && row.worker === worker && now() < row.leaseUntil;
  const holds = (row: Row<P> | undefined, worker: string): row is Row<P> =>
    held(row, worker, "leased") || held(row, worker, "cleaning");
  const view = (row: Row<P>): Leased<P> => ({
    id: row.id,
    ...(row.tenant === undefined ? {} : { tenant: row.tenant }),
    attempt: row.attempt,
    cleanupAttempts: row.cleanupAttempts,
    payload: row.payload,
    leaseUntil: row.leaseUntil,
  });

  return {
    enqueue(payload, tenant) {
      next += 1;
      const id = `lease-${next}`;
      rows.set(id, {
        id,
        tenant,
        payload,
        state: "queued",
        worker: undefined,
        attempt: 0,
        cleanupAttempts: 0,
        leaseUntil: 0,
        cleanupAt: 0,
        stopRequested: false,
        outcome: undefined,
        result: undefined,
      });
      return id;
    },
    requestStop(id) {
      const row = rows.get(id);
      if (row !== undefined) row.stopRequested = true;
    },
    async claim(worker, limit, leaseMs) {
      const out: Leased<P>[] = [];
      for (const row of rows.values()) {
        if (out.length >= limit) break;
        if (row.state !== "queued") continue;
        row.state = "leased";
        row.worker = worker;
        row.attempt += 1;
        row.leaseUntil = now() + leaseMs;
        out.push(view(row));
      }
      return out;
    },
    async renew(worker, ids, leaseMs) {
      const out = new Map<string, { stopRequested: boolean }>();
      for (const id of ids) {
        const row = rows.get(id);
        if (!holds(row, worker)) continue;
        // A renew never shortens a lease.
        row.leaseUntil = Math.max(row.leaseUntil, now() + leaseMs);
        out.set(id, { stopRequested: row.stopRequested });
      }
      return out;
    },
    async settle(worker, id, outcome, result) {
      const row = rows.get(id);
      if (!held(row, worker, "leased")) return false;
      row.outcome = outcome;
      row.result = result;
      if (outcome === "interrupted") {
        row.state = "cleanup";
        row.cleanupAt = now();
      } else row.state = "settled";
      return true;
    },
    async reapExpired(worker, limit, leaseMs) {
      const out: Leased<P>[] = [];
      const t = now();
      for (const row of rows.values()) {
        if (out.length >= limit) break;
        const lapsed = (row.state === "leased" || row.state === "cleaning") && t >= row.leaseUntil;
        const due = row.state === "cleanup" && t >= row.cleanupAt;
        if (!lapsed && !due) continue;
        row.state = "cleaning";
        row.worker = worker;
        row.leaseUntil = t + leaseMs;
        out.push(view(row));
      }
      return out;
    },
    async scheduleCleanup(worker, id, nextAt) {
      const row = rows.get(id);
      if (!held(row, worker, "cleaning")) return false;
      row.cleanupAttempts += 1;
      row.worker = undefined;
      if (nextAt === null) row.state = "abandoned";
      else {
        row.state = "cleanup";
        row.cleanupAt = nextAt;
      }
      return true;
    },
    async markCleaned(worker, id) {
      const row = rows.get(id);
      if (!held(row, worker, "cleaning")) return false;
      row.state = "cleaned";
      row.worker = undefined;
      return true;
    },
  };
}
