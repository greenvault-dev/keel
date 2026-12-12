import type { DatabaseSync } from "node:sqlite";
import type { Clock } from "@keel-kit/base";
import { err, ok, type Result } from "@keel-kit/result";
import { InvariantError } from "@keel-kit/result/invariant";
import { type FrozenFailure, SqliteFailures } from "./failures.ts";

export interface WriteGate {
  readonly frozen: boolean;
  /** Freezes writes on the connection; reads continue. Idempotent: a second call returns the first time. */
  freeze(): { frozenAt: number };
  /** Lets writes through again. A no-op when not frozen. */
  thaw(): void;
  /** `frozen` while frozen, so a writer can refuse before it starts instead of throwing mid-write. */
  check(): Result<void, FrozenFailure>;
}

/** The clock's epoch milliseconds as an ISO 8601 time, or the number itself when it is out of Date's range. */
function isoTime(ms: number): string {
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? String(ms) : date.toISOString();
}

/** Connections that already have a gate: two gates would thaw each other's freeze. */
const gated = new WeakSet<DatabaseSync>();

/**
 * A write gate over one connection. Freezing sets `PRAGMA query_only`, so SQLite itself rejects every write on
 * the connection with SQLITE_READONLY, including one that skipped `check()`: a write is rejected, never lost.
 * Reads continue, and a transaction already open when the gate freezes may still commit what it wrote. The
 * gate owns `query_only` on its connection; a second gate for the same connection is a bug.
 */
export function createWriteGate(db: DatabaseSync, clock: Pick<Clock, "now">): WriteGate {
  if (gated.has(db)) throw new InvariantError("this connection already has a write gate");
  gated.add(db);
  let frozenAt: number | undefined;
  return {
    get frozen(): boolean {
      return frozenAt !== undefined;
    },
    freeze(): { frozenAt: number } {
      if (frozenAt === undefined) {
        db.exec("PRAGMA query_only = ON");
        frozenAt = clock.now();
      }
      return { frozenAt };
    },
    thaw(): void {
      if (frozenAt === undefined) return;
      db.exec("PRAGMA query_only = OFF");
      frozenAt = undefined;
    },
    check(): Result<void, FrozenFailure> {
      if (frozenAt === undefined) return ok();
      return err(SqliteFailures.make("frozen", `writes are frozen since ${isoTime(frozenAt)}`));
    },
  };
}
