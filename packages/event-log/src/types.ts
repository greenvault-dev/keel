// The log contract: the shapes every store, hub, transport and reader agrees on.
import type { Clock } from "@keel-kit/base";

/**
 * Every body carries its type name; the registry that owns the name gives its version. An alias and not an
 * interface, so that it also counts as JSON.
 */
export type TypedBody = { type: string };

/** A position in one scope's seq space. Text form "<epoch>.<seq>"; the epoch matches [a-z2-7]{1,26}. */
export interface Cursor {
  epoch: string;
  seq: number;
}

/**
 * One collapsed entry. `seq` is the seq of its latest landing. A removed key reads back as a tombstone
 * entry whose body is `{ type: "log.removed", key }`, which `B` does not name: test bodies from reads
 * and frames with isTombstone before switching on their type. Keyed entries carry `rev`, the number of
 * landed writes to the key, and `pos`, the seq of the key's first landing, which never moves; an append's
 * pos is its seq. `field` names the field the latest extend appended to; an upsert clears it.
 */
export interface Entry<B = TypedBody> {
  seq: number;
  pos: number;
  at: number;
  v: number;
  body: B;
  key?: string;
  rev?: number;
  field?: string;
}

/**
 * One write. An upsert of a body equal to the held one, a remove of an absent key and an extend by
 * nothing are no-ops and take no seq.
 */
export type Write<B = TypedBody> =
  | { op: "append"; body: B }
  | { op: "upsert"; key: string; body: B }
  | { op: "extend"; key: string; field: string; body: B }
  | { op: "remove"; key: string };

/** What a landed write changed. A delta exists only in live frames; reads return entries. */
export type Change<B = TypedBody> =
  | { kind: "entry"; entry: Entry<B> }
  | {
      kind: "delta";
      key: string;
      seq: number;
      at: number;
      v: number;
      rev: number;
      field: string;
      body: B;
    };

/**
 * The state of one scope: its epoch, its last seq, the highest seq removed by prune (`floor`), the
 * number of stored entries, tombstones included (`size`), and whether the scope was dropped (`gone`).
 */
export interface Head {
  epoch: string;
  seq: number;
  floor: number;
  size: number;
  gone: boolean;
}

/**
 * The outcome of a write. `landed` names the seq before the batch (`from`), the seq each write took
 * (null for a no-op or a write superseded later in the batch), the head after it and the changes in seq
 * order. A status union, because every status is domain data.
 */
export type WriteOutcome<B = TypedBody> =
  | { status: "landed"; from: number; seqs: (number | null)[]; head: Head; changes: Change<B>[] }
  | { status: "duplicate"; head: Head }
  | { status: "scope_gone" };

/** A producer numbers its batches; a batch at or below the last one landed is a duplicate. */
export interface WriteOptions {
  producer?: { id: string; batch: number };
}

/** One snapshot read. */
export interface Page<B> {
  entries: Entry<B>[];
  head: Head;
  more: boolean;
}

export interface PageLimits {
  limit: number;
  maxBytes: number;
}

export interface LogReader<B = TypedBody> {
  /** Collapsed entries with seq > after, in seq order; at least one when any exists. */
  read(scope: string, after: number, o: PageLimits): Promise<Page<B>>;
  /** The newest entries by pos below beforePos, tombstones left out, oldest first; `more` when older remain. */
  window(
    scope: string,
    o: { beforePos?: number; limit: number; maxBytes: number },
  ): Promise<Page<B>>;
  head(scope: string): Promise<Head>;
}

export interface LogWriter<B = TypedBody> {
  /**
   * Lands a batch atomically. Bodies are checked by type name through versionOf, not parsed against
   * their schemas; an unregistered or `log.` type throws InvariantError.
   */
  write(scope: string, w: readonly Write<B>[], o?: WriteOptions): Promise<WriteOutcome<B>>;
  /**
   * Runs `plan` inside the scope's serialized lane, so `get` sees the committed value, and lands what it
   * returns. The store checks the producer and the scope first: for a duplicate batch or a gone scope it
   * returns `duplicate` or `scope_gone` without calling `plan`.
   */
  writeWith(
    scope: string,
    plan: (get: (key: string) => Promise<Entry<B> | undefined>) => Promise<readonly Write<B>[]>,
    o?: WriteOptions,
  ): Promise<WriteOutcome<B>>;
  /**
   * Removes entries with seq below `before.seq` or written before `before.at`; floor is the highest seq
   * removed. A pruned keyed entry leaves its rev and pos behind, so the key's next landing continues them.
   */
  prune(
    scope: string,
    before: { at?: number; seq?: number },
  ): Promise<{ removed: number; floor: number }>;
  /** Empties the scope and starts a new epoch at seq 0. A gone scope stays gone. */
  resetScope(scope: string): Promise<Head>;
  /** Empties the scope for good: later writes return scope_gone and reads report gone. */
  dropScope(scope: string): Promise<void>;
}

export interface LogStore<B = TypedBody> extends LogReader<B>, LogWriter<B> {}

export interface StoreConfig<B> {
  clock: Pick<Clock, "now">;
  /** The version of the registry that owns the body's type: composeVersionOf(...registries). */
  versionOf(body: B): number;
  /** A fresh epoch, [a-z2-7]{1,26}. A store's default draws it from base's Random (randomEpoch). */
  newEpoch?(): string;
}

/** Cross-process hints that a scope moved. A hint only: the hub re-reads from its own cursor. */
export interface Wakeups {
  start(onWake: (scope: string, seq: number) => void, onReconnect: () => void): Promise<void>;
  stop(): Promise<void>;
}

/** A live frame covers (from, head] of one epoch. */
export interface Frame<B = TypedBody> {
  epoch: string;
  from: number;
  head: number;
  changes: Change<B>[];
}
