// The in-memory LogStore and Wakeups: test and dev only. They pass the same contracts as real stores.
import { createKeyedLane, type Random, systemRandom } from "@keel-kit/base";
import { InvariantError } from "@keel-kit/result";
import { randomEpoch } from "../cursor.ts";
import { bodyBytes } from "../json.ts";
import { type PrunedKey, planWrites } from "../plan.ts";
import { isTombstone } from "../registry.ts";
import type {
  Entry,
  Head,
  LogStore,
  Page,
  StoreConfig,
  TypedBody,
  Wakeups,
  Write,
  WriteOptions,
  WriteOutcome,
} from "../types.ts";

interface ScopeState<B> {
  epoch: string;
  seq: number;
  floor: number;
  gone: boolean;
  /** Collapsed entries by seq, in ascending seq order. */
  rows: Map<number, Entry<B>>;
  byKey: Map<string, number>;
  /** Keys whose entry prune removed and that have not landed since. */
  pruned: Map<string, PrunedKey>;
  producers: Map<string, number>;
}

export interface MemoryLogStoreOptions<B> extends StoreConfig<B> {
  /** Called after every write that took a seq, as a real store notifies at commit. */
  notify?(scope: string, seq: number): void;
  /** The randomness behind the default epochs, when `newEpoch` is not given. Default: systemRandom. */
  random?: Random;
}

/** A JSON copy, so callers never share objects with the store. */
function copy<T>(v: T): T {
  const out: T = JSON.parse(JSON.stringify(v));
  return out;
}

function checkLimits(o: { limit: number; maxBytes: number }): void {
  if (!Number.isSafeInteger(o.limit) || o.limit < 1)
    throw new InvariantError(`page limit ${o.limit} must be a whole number from 1`);
  if (!(o.maxBytes >= 0))
    throw new InvariantError(`page maxBytes ${o.maxBytes} must be at least 0`);
}

/** Takes entries in order until the limit or the byte budget is reached; always at least one. */
function take<B>(
  rows: readonly Entry<B>[],
  o: { limit: number; maxBytes: number },
): { taken: Entry<B>[]; more: boolean } {
  const taken: Entry<B>[] = [];
  let bytes = 0;
  for (const row of rows) {
    const size = bodyBytes(row.body);
    if (taken.length >= o.limit || (taken.length > 0 && bytes + size > o.maxBytes)) break;
    taken.push(copy(row));
    bytes += size;
  }
  return { taken, more: taken.length < rows.length };
}

/**
 * A LogStore in memory, for tests and development. Each instance starts every scope in its own new
 * epoch. Writes to one scope run one at a time; scopes never wait on each other.
 */
export function memoryLogStore<B extends TypedBody>(cfg: MemoryLogStoreOptions<B>): LogStore<B> {
  const fallback = randomEpoch(cfg.random ?? systemRandom);
  const newEpoch = (): string => cfg.newEpoch?.() ?? fallback();
  const epoch = newEpoch();
  const scopes = new Map<string, ScopeState<B>>();
  const lane = createKeyedLane();

  const state = (scope: string): ScopeState<B> => {
    let s = scopes.get(scope);
    if (s === undefined) {
      s = {
        epoch,
        seq: 0,
        floor: 0,
        gone: false,
        rows: new Map(),
        byKey: new Map(),
        pruned: new Map(),
        producers: new Map(),
      };
      scopes.set(scope, s);
    }
    return s;
  };
  const headOf = (s: ScopeState<B>): Head => ({
    epoch: s.epoch,
    seq: s.seq,
    floor: s.floor,
    size: s.rows.size,
    gone: s.gone,
  });
  const emptyPage = (s: ScopeState<B>): Page<B> => ({ entries: [], head: headOf(s), more: false });

  const duplicate = (s: ScopeState<B>, o: WriteOptions | undefined): boolean => {
    const p = o?.producer;
    if (p === undefined) return false;
    if (!Number.isSafeInteger(p.batch))
      throw new InvariantError(`producer batch ${p.batch} is not whole`);
    const last = s.producers.get(p.id);
    return last !== undefined && p.batch <= last;
  };

  const land = (
    scope: string,
    s: ScopeState<B>,
    writes: readonly Write<B>[],
    o: WriteOptions | undefined,
  ): WriteOutcome<B> => {
    const from = s.seq;
    const planned = planWrites({
      writes,
      held: (key) => {
        const seq = s.byKey.get(key);
        return seq === undefined ? undefined : s.rows.get(seq);
      },
      pruned: (key) => s.pruned.get(key),
      seq: s.seq,
      at: cfg.clock.now(),
      versionOf: (b) => cfg.versionOf(b),
    });
    for (const entry of planned.entries) {
      const stored = copy(entry);
      if (stored.key !== undefined) {
        const old = s.byKey.get(stored.key);
        if (old !== undefined) s.rows.delete(old);
        s.byKey.set(stored.key, stored.seq);
        s.pruned.delete(stored.key);
      }
      s.rows.set(stored.seq, stored);
    }
    s.seq = planned.seq;
    if (o?.producer !== undefined) s.producers.set(o.producer.id, o.producer.batch);
    const head = headOf(s);
    if (planned.seq > from) cfg.notify?.(scope, planned.seq);
    return { status: "landed", from, seqs: planned.seqs, head, changes: copy(planned.changes) };
  };

  return {
    async read(scope, after, o) {
      checkLimits(o);
      const s = state(scope);
      if (s.gone) return emptyPage(s);
      const rows = [...s.rows.values()].filter((e) => e.seq > after);
      const { taken, more } = take(rows, o);
      return { entries: taken, head: headOf(s), more };
    },
    async window(scope, o) {
      checkLimits(o);
      const s = state(scope);
      if (s.gone) return emptyPage(s);
      const before = o.beforePos;
      const rows = [...s.rows.values()]
        .filter((e) => !isTombstone(e.body) && (before === undefined || e.pos < before))
        .toSorted((a, b) => b.pos - a.pos);
      const { taken, more } = take(rows, o);
      return { entries: taken.toReversed(), head: headOf(s), more };
    },
    async head(scope) {
      return headOf(state(scope));
    },
    write(scope, writes, o) {
      return lane.run(scope, async () => {
        const s = state(scope);
        if (s.gone) return { status: "scope_gone" };
        if (duplicate(s, o)) return { status: "duplicate", head: headOf(s) };
        return land(scope, s, writes, o);
      });
    },
    writeWith(scope, plan, o) {
      return lane.run(scope, async () => {
        const s = state(scope);
        if (s.gone) return { status: "scope_gone" };
        if (duplicate(s, o)) return { status: "duplicate", head: headOf(s) };
        const writes = await plan(async (key) => {
          const seq = s.byKey.get(key);
          const entry = seq === undefined ? undefined : s.rows.get(seq);
          return entry === undefined || isTombstone(entry.body) ? undefined : copy(entry);
        });
        if (s.gone) return { status: "scope_gone" };
        return land(scope, s, writes, o);
      });
    },
    prune(scope, before) {
      return lane.run(scope, async () => {
        const s = state(scope);
        let removed = 0;
        for (const [seq, entry] of s.rows) {
          const old =
            (before.seq !== undefined && seq < before.seq) ||
            (before.at !== undefined && entry.at < before.at);
          if (!old) continue;
          s.rows.delete(seq);
          if (entry.key !== undefined) {
            s.byKey.delete(entry.key);
            s.pruned.set(entry.key, {
              rev: entry.rev ?? 0,
              pos: entry.pos,
              removed: isTombstone(entry.body),
            });
          }
          s.floor = Math.max(s.floor, seq);
          removed += 1;
        }
        return { removed, floor: s.floor };
      });
    },
    resetScope(scope) {
      return lane.run(scope, async () => {
        const s = state(scope);
        if (s.gone) return headOf(s);
        s.epoch = newEpoch();
        s.seq = 0;
        s.floor = 0;
        s.rows.clear();
        s.byKey.clear();
        s.pruned.clear();
        s.producers.clear();
        return headOf(s);
      });
    },
    dropScope(scope) {
      return lane.run(scope, async () => {
        const s = state(scope);
        s.gone = true;
        s.rows.clear();
        s.byKey.clear();
        s.pruned.clear();
        s.producers.clear();
      });
    },
  };
}

/** In-process Wakeups: the test plays the notification connection. */
export interface MemoryWakeups extends Wakeups {
  /** Delivers a wake, as a notification would; nothing happens before start or after stop. */
  wake(scope: string, seq: number): void;
  /** Reports a restored connection, as after a dropped notification channel. */
  reconnect(): void;
  readonly started: boolean;
}

export function memoryWakeups(): MemoryWakeups {
  let handlers:
    | { onWake: (scope: string, seq: number) => void; onReconnect: () => void }
    | undefined;
  return {
    async start(onWake, onReconnect) {
      handlers = { onWake, onReconnect };
    },
    async stop() {
      handlers = undefined;
    },
    wake(scope, seq) {
      handlers?.onWake(scope, seq);
    },
    reconnect() {
      handlers?.onReconnect();
    },
    get started() {
      return handlers !== undefined;
    },
  };
}
