// The precedence table: whether an existing lock is held or may be reclaimed. Pure; the same rules apply
// in every liveness mode, and the first match wins.
import type { LockHolder } from "./holder.ts";
import type { Probe } from "./probe.ts";

/** How staleness is judged: pid evidence, or progress (the holder file's mtime, moved by heartbeats). */
export type Liveness =
  | { readonly mode: "pid" }
  | { readonly mode: "progress"; readonly staleAfterMs: number; readonly autoHeartbeatMs?: number };

/** What was found at the lock path. */
export interface Observation {
  /** The parsed record; undefined when holder.json is missing or unreadable. */
  readonly holder?: LockHolder;
  /** The record's mtime: the last heartbeat. */
  readonly holderMtimeMs?: number;
  /** The lock directory's mtime: its age while it has no readable record. */
  readonly dirMtimeMs: number;
}

/** Why a verdict was reached, one reason per row of the table. */
export const VERDICT_REASONS = [
  "previous_life",
  "same_instance",
  "dead",
  "live_pid",
  "foreign_host",
  "fresh",
  "stale",
  "orphan_young",
  "orphan",
] as const;
export type VerdictReason = (typeof VERDICT_REASONS)[number];

export interface Verdict {
  readonly reclaim: boolean;
  readonly reason: VerdictReason;
  /** The row of the precedence table that matched, 1 to 6. */
  readonly row: 1 | 2 | 3 | 4 | 5 | 6;
}

export interface Judge {
  readonly self: Probe;
  readonly liveness: Liveness;
  readonly orphanAfterMs: number;
  readonly now: number;
}

/** Applies the precedence table to one observation. */
export function judge(o: Observation, j: Judge): Verdict {
  const h = o.holder;
  // 6. A missing or unreadable record is held while the directory is younger than orphanAfterMs.
  if (h === undefined) {
    return j.now - o.dirMtimeMs < j.orphanAfterMs
      ? { reclaim: false, reason: "orphan_young", row: 6 }
      : { reclaim: true, reason: "orphan", row: 6 };
  }
  const sameHost = h.host === j.self.host;
  if (sameHost && h.pid === j.self.pid) {
    // 1. Our host and pid with another instanceId: a previous life of this pid.
    if (h.instanceId !== j.self.instanceId)
      return { reclaim: true, reason: "previous_life", row: 1 };
    // 2. Our own instance under another token: no re-entrancy.
    return { reclaim: false, reason: "same_instance", row: 2 };
  }
  // 3. Same host, and both the pid and the child (if any) are dead.
  if (
    sameHost &&
    !j.self.isAlive(h.pid) &&
    (h.childPid === undefined || !j.self.isAlive(h.childPid))
  ) {
    return { reclaim: true, reason: "dead", row: 3 };
  }
  // 4. Pid mode: a live pid or child holds, and a foreign host always holds.
  if (j.liveness.mode === "pid") {
    return { reclaim: false, reason: sameHost ? "live_pid" : "foreign_host", row: 4 };
  }
  // 5. Progress mode: no heartbeat for longer than staleAfterMs is stale, whatever the pids say.
  const beat = o.holderMtimeMs ?? o.dirMtimeMs;
  return j.now - beat > j.liveness.staleAfterMs
    ? { reclaim: true, reason: "stale", row: 5 }
    : { reclaim: false, reason: "fresh", row: 5 };
}
