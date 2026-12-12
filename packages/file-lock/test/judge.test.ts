import { expect, it } from "vitest";
import type { LockHolder } from "../src/holder.ts";
import { judge, type Liveness, type Observation, type VerdictReason } from "../src/judge.ts";
import { fakeProbe } from "../src/testing/probe.ts";

// The precedence table on its own: one test per row and branch, each naming the row it must match.
const self = fakeProbe({ host: "here", pid: 10, instanceId: "me", alive: new Set([10, 20, 21]) });
const NOW = 100_000;
const PID: Liveness = { mode: "pid" };
const PROGRESS: Liveness = { mode: "progress", staleAfterMs: 1_000 };

function holder(over: Partial<LockHolder>): LockHolder {
  return { pid: 20, host: "here", instanceId: "other", startedAt: 0, token: "t", ...over };
}

function seen(h: LockHolder | undefined, beatAgo = 0, dirAgo = 0): Observation {
  const base = { dirMtimeMs: NOW - dirAgo };
  return h === undefined ? base : { ...base, holder: h, holderMtimeMs: NOW - beatAgo };
}

interface Row {
  readonly name: string;
  readonly o: Observation;
  readonly liveness: Liveness;
  readonly want: { reclaim: boolean; reason: VerdictReason; row: number };
}

const rows: readonly Row[] = [
  {
    name: "our pid under another instanceId is reclaimed even when fresh and alive",
    o: seen(holder({ pid: 10, instanceId: "earlier" })),
    liveness: PROGRESS,
    want: { reclaim: true, reason: "previous_life", row: 1 },
  },
  {
    name: "our own instance is contended even when stale",
    o: seen(holder({ pid: 10, instanceId: "me" }), 50_000),
    liveness: PROGRESS,
    want: { reclaim: false, reason: "same_instance", row: 2 },
  },
  {
    name: "our pid on another host is not ours",
    o: seen(holder({ pid: 10, host: "there", instanceId: "earlier" })),
    liveness: PID,
    want: { reclaim: false, reason: "foreign_host", row: 4 },
  },
  {
    name: "a dead pid without a child is reclaimed",
    o: seen(holder({ pid: 30 })),
    liveness: PID,
    want: { reclaim: true, reason: "dead", row: 3 },
  },
  {
    name: "a dead pid and a dead child are reclaimed while the heartbeat is fresh",
    o: seen(holder({ pid: 30, childPid: 31 })),
    liveness: PROGRESS,
    want: { reclaim: true, reason: "dead", row: 3 },
  },
  {
    name: "a dead pid with a live child holds in pid mode",
    o: seen(holder({ pid: 30, childPid: 21 })),
    liveness: PID,
    want: { reclaim: false, reason: "live_pid", row: 4 },
  },
  {
    name: "a live pid holds in pid mode however old",
    o: seen(holder({}), 10_000_000, 10_000_000),
    liveness: PID,
    want: { reclaim: false, reason: "live_pid", row: 4 },
  },
  {
    name: "a foreign host with dead-looking pids holds in pid mode",
    o: seen(holder({ host: "there", pid: 30 })),
    liveness: PID,
    want: { reclaim: false, reason: "foreign_host", row: 4 },
  },
  {
    name: "a live pid is stale past staleAfterMs in progress mode",
    o: seen(holder({}), 1_001),
    liveness: PROGRESS,
    want: { reclaim: true, reason: "stale", row: 5 },
  },
  {
    name: "a heartbeat exactly staleAfterMs ago is still fresh",
    o: seen(holder({}), 1_000),
    liveness: PROGRESS,
    want: { reclaim: false, reason: "fresh", row: 5 },
  },
  {
    name: "a foreign host is judged on progress: fresh",
    o: seen(holder({ host: "there", pid: 30 }), 999),
    liveness: PROGRESS,
    want: { reclaim: false, reason: "fresh", row: 5 },
  },
  {
    name: "a foreign host is judged on progress: stale",
    o: seen(holder({ host: "there", pid: 20 }), 1_001),
    liveness: PROGRESS,
    want: { reclaim: true, reason: "stale", row: 5 },
  },
  {
    name: "a missing record younger than orphanAfterMs holds",
    o: seen(undefined, 0, 4_999),
    liveness: PROGRESS,
    want: { reclaim: false, reason: "orphan_young", row: 6 },
  },
  {
    name: "a missing record orphanAfterMs old is reclaimed, in pid mode too",
    o: seen(undefined, 0, 5_000),
    liveness: PID,
    want: { reclaim: true, reason: "orphan", row: 6 },
  },
];

for (const row of rows) {
  it(`row ${String(row.want.row)}: ${row.name}`, () => {
    expect(judge(row.o, { self, liveness: row.liveness, orphanAfterMs: 5_000, now: NOW })).toEqual(
      row.want,
    );
  });
}
