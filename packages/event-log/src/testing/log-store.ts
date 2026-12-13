// The in-memory LogStore and Wakeups: test and dev only. They pass the same contracts as real stores.
import { createKeyedLane, type Random, systemRandom } from "@keel-kit/base";
import { randomEpoch } from "../cursor.ts";
import {
  checkFinite,
  checkName,
  checkPageLimits,
  checkProducer,
  checkScope,
  checkWhole,
  isDuplicateBatch,
  takePage,
} from "../page.ts";
import { checkWrites, type PrunedKey, planWrites } from "../plan.ts";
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

/** The rows as a page source for takePage. */
const fromRows =
  <B>(rows: readonly Entry<B>[]) =>
  async (after: Entry<B> | undefined, count: number): Promise<readonly Entry<B>[]> => {
    const from = after === undefined ? 0 : rows.indexOf(after) + 1;
    return rows.slice(from, from + count);
  };

/** A page of the rows, each taken entry a copy. */
async function take<B>(
  rows: readonly Entry<B>[],
  o: { limit: number; maxBytes: number },
): Promise<{ taken: Entry<B>[]; more: boolean }> {
  const { taken, more } = await takePage(fromRows(rows), o, o.limit + 1);
  return { taken: taken.map(copy), more };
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
    const p = checkProducer(o);
    return p !== undefined && isDuplicateBatch(s.producers.get(p.id), p.batch);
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
      checkPageLimits(o);
      checkScope(scope);
      checkWhole(after, "read after");
      const s = state(scope);
      if (s.gone) return emptyPage(s);
      const rows = [...s.rows.values()].filter((e) => e.seq > after);
      const { taken, more } = await take(rows, o);
      return { entries: taken, head: headOf(s), more };
    },
    async window(scope, o) {
      checkPageLimits(o);
      checkScope(scope);
      if (o.beforePos !== undefined) checkWhole(o.beforePos, "window beforePos");
      const s = state(scope);
      if (s.gone) return emptyPage(s);
      const before = o.beforePos;
      const rows = [...s.rows.values()]
        .filter((e) => !isTombstone(e.body) && (before === undefined || e.pos < before))
        .toSorted((a, b) => b.pos - a.pos);
      const { taken, more } = await take(rows, o);
      return { entries: taken.toReversed(), head: headOf(s), more };
    },
    async head(scope) {
      checkScope(scope);
      return headOf(state(scope));
    },
    async write(scope, writes, o) {
      checkScope(scope);
      checkProducer(o);
      checkWrites(writes, (b) => cfg.versionOf(b));
      return lane.run(scope, async () => {
        const s = state(scope);
        if (s.gone) return { status: "scope_gone" };
        if (duplicate(s, o)) return { status: "duplicate", head: headOf(s) };
        return land(scope, s, writes, o);
      });
    },
    async writeWith(scope, plan, o) {
      checkScope(scope);
      checkProducer(o);
      return lane.run(scope, async () => {
        const s = state(scope);
        if (s.gone) return { status: "scope_gone" };
        if (duplicate(s, o)) return { status: "duplicate", head: headOf(s) };
        const writes = await plan(async (key) => {
          checkName(key, "a key");
          const seq = s.byKey.get(key);
          const entry = seq === undefined ? undefined : s.rows.get(seq);
          return entry === undefined || isTombstone(entry.body) ? undefined : copy(entry);
        });
        if (s.gone) return { status: "scope_gone" };
        return land(scope, s, writes, o);
      });
    },
    async prune(scope, before) {
      checkScope(scope);
      if (before.seq !== undefined) checkWhole(before.seq, "prune before.seq");
      if (before.at !== undefined) checkFinite(before.at, "prune before.at");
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
    async resetScope(scope) {
      checkScope(scope);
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
    async dropScope(scope) {
      checkScope(scope);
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
