// Teardown deps that start and stop nothing: every call is recorded in order, the process table and the
// holders are in memory, and chosen steps fail. A helper for testing what a teardown does, not a seam.
import { type Clock, systemClock } from "@keel-kit/base";
import {
  type LockFailure,
  LockFailures,
  type LockHolder,
  type Released,
} from "@keel-kit/file-lock";
import { noopLogger } from "@keel-kit/log";
import { err, ok, type Result } from "@keel-kit/result";
import type { OwnedRecord } from "../claims.ts";
import type { Holders } from "../holders.ts";
import type { KillGroupOutcome } from "../kill.ts";
import type { Proc } from "../ps.ts";
import { createStopperRegistry, type Stopper } from "../stopper.ts";
import type { TeardownDeps } from "../teardown.ts";

/** Holder records in memory: `<type> <id>` to the sessions holding it. Every hold counts as alive. */
export type MemoryHolders<T extends string> = Holders<T> & {
  readonly table: ReadonlyMap<string, ReadonlySet<string>>;
};

const key = (t: string, id: string): string => `${t} ${id}`;

/** The holder a `contendedLocks` path reports. */
const OTHER_HOLDER: LockHolder = {
  pid: 4_194_305,
  host: "other",
  instanceId: "other",
  startedAt: 0,
  token: "other-token",
};

export function memoryHolders<T extends string>(): MemoryHolders<T> {
  const table = new Map<string, Set<string>>();
  return {
    table,
    async add(t, id, h) {
      const k = key(t, id);
      table.set(k, new Set([...(table.get(k) ?? []), h.session]));
      await Promise.resolve();
    },
    async drop(t, id, session) {
      table.get(key(t, id))?.delete(session);
      await Promise.resolve();
    },
    async others(t, id, session) {
      await Promise.resolve();
      return [...(table.get(key(t, id)) ?? [])].filter((s) => s !== session).toSorted();
    },
  };
}

export interface RecordingTeardownOptions<T extends string> {
  /** The resource types and their stoppers. */
  readonly stoppers?: Partial<Record<T, Stopper>>;
  /** The process table each call to procs returns. Default: one row for this process. */
  readonly procs?: Proc[] | (() => Proc[]);
  /** Shared between owners to play several sessions on one machine. */
  readonly holders?: Holders<T>;
  /** pgids whose kill fails (KILL did not take). */
  readonly failKill?: Iterable<number>;
  /** Lock paths another holder has taken over (`contended` naming that holder). */
  readonly contendedLocks?: Iterable<string>;
  /** Lock paths whose record could not be confirmed (`contended` with no holder). */
  readonly unsureLocks?: Iterable<string>;
  /** Directory paths whose removal throws. */
  readonly failDirs?: Iterable<string>;
  /** When true, saveRecord throws. */
  readonly failSave?: boolean;
  readonly clock?: Clock;
}

export type RecordingTeardownDeps<T extends string> = TeardownDeps<T> & {
  /** Every call in order: `kill <pgid>`, `stop <type> <id>`, `release <path>`, `remove <path>`, `save <n>`. */
  readonly calls: readonly string[];
  /** Every record saveRecord received, undefined for a removal. */
  readonly saved: readonly (OwnedRecord<T> | undefined)[];
};

export function recordingTeardownDeps<T extends string>(
  o: RecordingTeardownOptions<T> = {},
): RecordingTeardownDeps<T> {
  const calls: string[] = [];
  const saved: (OwnedRecord<T> | undefined)[] = [];
  const failKill = new Set(o.failKill ?? []);
  const contended = new Set(o.contendedLocks ?? []);
  const unsure = new Set(o.unsureLocks ?? []);
  const failDirs = new Set(o.failDirs ?? []);
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Object.entries widens the record's own keys
  const entries = Object.entries(o.stoppers ?? {}) as [T, Stopper][];
  const registry = createStopperRegistry<T>(entries.map(([t]) => t));
  for (const [t, s] of entries) {
    registry.register(t, {
      async stop(id) {
        calls.push(`stop ${t} ${id}`);
        await s.stop(id);
      },
      isGone: (id) => s.isGone(id),
    });
  }
  const self: Proc = { pid: process.pid, ppid: process.ppid, pgid: process.pid, cmd: "node" };
  const procs = o.procs ?? [self];
  return {
    calls,
    saved,
    stoppers: registry,
    async killGroup(pgid): Promise<KillGroupOutcome> {
      calls.push(`kill ${pgid}`);
      await Promise.resolve();
      return failKill.has(pgid)
        ? { killed: false, escalated: true }
        : { killed: true, escalated: false };
    },
    releaseLock(path): Result<Released, LockFailure> {
      calls.push(`release ${path}`);
      if (contended.has(path)) {
        return err(
          LockFailures.make("contended", "another holder took the lock", { holder: OTHER_HOLDER }),
        );
      }
      if (unsure.has(path)) {
        return err(LockFailures.make("contended", "the lock record could not be confirmed", {}));
      }
      return ok("released");
    },
    async removeDir(path) {
      calls.push(`remove ${path}`);
      await Promise.resolve();
      if (failDirs.has(path)) throw new Error(`cannot remove ${path}`);
      return "removed";
    },
    async saveRecord(r) {
      calls.push(`save ${r?.claims.length ?? 0}`);
      await Promise.resolve();
      if (o.failSave === true) throw new Error("cannot save the record");
      saved.push(r);
    },
    async procs() {
      await Promise.resolve();
      return typeof procs === "function" ? procs() : procs;
    },
    ...(o.holders === undefined ? {} : { holders: o.holders }),
    graceMs: 0,
    stepTimeoutMs: 1000,
    clock: o.clock ?? systemClock(),
    logger: noopLogger,
  };
}
