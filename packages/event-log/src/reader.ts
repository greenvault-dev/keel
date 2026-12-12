// The client rules of the log, as one pure function: what a follower delivers, when it resubscribes and
// when its consumer must start over. No clock, no socket, no store.
import { assertNever } from "@keel-kit/result/invariant";
import { fieldText } from "./json.ts";
import { isTombstone } from "./registry.ts";
import type { Change, Cursor, Entry, Frame, TypedBody } from "./types.ts";

export const READER_PHASES: readonly ["replaying", "live"] = ["replaying", "live"];
export type ReaderPhase = (typeof READER_PHASES)[number];

/** What the reader remembers of a key: its rev and, for an extended key, the text delivered so far. */
export interface ReaderKey {
  readonly rev: number;
  readonly field?: string;
  readonly text?: string;
}

export interface ReaderState {
  /** The epoch of the seq space; null before the server named one. */
  readonly epoch: string | null;
  /** The cursor: everything up to it is held. A resubscribe starts here. */
  readonly seq: number;
  /** The highest seq delivered or covered since the last reset; nothing at or below it is delivered again. */
  readonly delivered: number;
  readonly phase: ReaderPhase;
  readonly keys: ReadonlyMap<string, ReaderKey>;
}

/** What the follower feeds the reader: the server's messages, and the moment it (re)subscribes. */
export type ReaderInput<B = TypedBody> =
  | { t: "subscribing" }
  | { t: "replay"; epoch: string; changes: Change<B>[] }
  | { t: "caughtUp"; cursor: Cursor }
  | ({ t: "live" } & Frame<B>)
  | { t: "reset"; cursor: Cursor; replay: "full" | "none" };

export interface ReaderStep<B> {
  state: ReaderState;
  /** The changes to hand to the consumer, in order. */
  deliver: Change<B>[];
  /** Subscribe again from state's cursor (state.seq; from nothing after resetConsumer). */
  resubscribe?: true;
  /** The consumer must drop what it holds before the next delivery. */
  resetConsumer?: true;
}

/** A reader that holds everything up to `from`, or nothing; it starts replaying. */
export function createReader(from: Cursor | null): ReaderState {
  return {
    epoch: from?.epoch ?? null,
    seq: from?.seq ?? 0,
    delivered: from?.seq ?? 0,
    phase: "replaying",
    keys: new Map(),
  };
}

/** The cursor to subscribe from, or null to start from nothing. */
export function readerCursor(s: ReaderState): Cursor | null {
  return s.epoch === null ? null : { epoch: s.epoch, seq: s.seq };
}

type Applied<B> =
  | {
      status: "ok";
      keys: ReadonlyMap<string, ReaderKey>;
      deliver: Change<B>[];
      delivered: number;
      /** Applying ended before a delta it could not place; nothing from that delta on was applied. */
      stopped: boolean;
    }
  | { status: "gap" }
  | { status: "reset" };

/**
 * What apply does with a delta it cannot place. A live frame on a live reader reports a gap. A live frame
 * on a replaying reader stops there, so neither the cursor nor `delivered` passes the delta and the
 * replay restates its key. A replay holds entries only, so a stray delta in one is skipped.
 */
type Unplaceable = "gap" | "stop" | "skip";

function seqOf<B>(c: Change<B>): number {
  return c.kind === "entry" ? c.entry.seq : c.seq;
}

function keyState(entry: Entry<unknown>): ReaderKey {
  const rev = entry.rev ?? 0;
  if (entry.field === undefined) return { rev };
  const text = fieldText(entry.body, entry.field);
  return text === undefined ? { rev, field: entry.field } : { rev, field: entry.field, text };
}

/** Applies changes through the per-change guards; `unplaceable` decides what a delta without its base does. */
function apply<B extends TypedBody>(
  s: ReaderState,
  changes: readonly Change<B>[],
  unplaceable: Unplaceable,
): Applied<B> {
  let keys: Map<string, ReaderKey> | undefined;
  const get = (k: string): ReaderKey | undefined => (keys ?? s.keys).get(k);
  const own = (): Map<string, ReaderKey> => {
    keys ??= new Map(s.keys);
    return keys;
  };
  const deliver: Change<B>[] = [];
  let delivered = s.delivered;
  for (const change of changes) {
    const seq = seqOf(change);
    if (seq <= Math.max(s.seq, delivered)) continue;
    if (change.kind === "delta") {
      const held = get(change.key);
      if (change.rev <= (held?.rev ?? 0)) {
        delivered = seq;
        continue;
      }
      if (
        held === undefined ||
        change.rev > held.rev + 1 ||
        held.field !== change.field ||
        held.text === undefined
      ) {
        if (unplaceable === "gap") return { status: "gap" };
        if (unplaceable === "stop")
          return { status: "ok", keys: keys ?? s.keys, deliver, delivered, stopped: true };
        continue;
      }
      const text = fieldText(change.body, change.field) ?? "";
      own().set(change.key, { rev: change.rev, field: change.field, text: held.text + text });
      deliver.push(change);
      delivered = seq;
      continue;
    }
    const entry = change.entry;
    delivered = seq;
    if (entry.key === undefined) {
      deliver.push(change);
      continue;
    }
    const held = get(entry.key);
    if (held !== undefined && entry.rev !== undefined && entry.rev <= held.rev) continue;
    if (isTombstone(entry.body)) {
      own().delete(entry.key);
      deliver.push(change);
      continue;
    }
    const field = entry.field;
    if (held?.text !== undefined && field !== undefined && held.field === field) {
      const text = fieldText(entry.body, field);
      if (text === undefined || !text.startsWith(held.text)) return { status: "reset" };
      own().set(entry.key, { rev: entry.rev ?? held.rev, field, text });
      const suffix = text.slice(held.text.length);
      if (suffix.length > 0)
        deliver.push({
          kind: "delta",
          key: entry.key,
          seq: entry.seq,
          at: entry.at,
          v: entry.v,
          rev: entry.rev ?? held.rev,
          field,
          body: { ...entry.body, [field]: suffix },
        });
      continue;
    }
    own().set(entry.key, keyState(entry));
    deliver.push(change);
  }
  return { status: "ok", keys: keys ?? s.keys, deliver, delivered, stopped: false };
}

function startOver<B>(): ReaderStep<B> {
  return { state: createReader(null), deliver: [], resubscribe: true, resetConsumer: true };
}

/**
 * The only implementation of the client rules. A replay is a snapshot and is never gap-checked; the
 * cursor becomes caughtUp's head. While replaying, a live frame that starts past the cursor is
 * discarded; once live, such a frame means one was lost, and the reader asks to resubscribe once. A
 * frame from another epoch is dropped. A replaying reader applies a live frame only up to a delta it cannot
 * place and keeps its cursor there, so the replay restates that key. A delta at or below the held rev is dropped, and one past the
 * next rev is a gap. A full extend value after delivered text yields only the unseen suffix; a value
 * that does not extend it asks the consumer to start over. A tombstone clears its key.
 */
export function step<B extends TypedBody>(s: ReaderState, i: ReaderInput<B>): ReaderStep<B> {
  const unchanged: ReaderStep<B> = { state: s, deliver: [] };
  switch (i.t) {
    case "subscribing":
      return { state: s.phase === "replaying" ? s : { ...s, phase: "replaying" }, deliver: [] };
    case "replay": {
      if (s.epoch !== null && s.epoch !== i.epoch) return unchanged;
      const r = apply(s, i.changes, "skip");
      if (r.status === "reset") return startOver();
      if (r.status === "gap") return unchanged;
      return {
        state: { ...s, epoch: i.epoch, keys: r.keys, delivered: r.delivered },
        deliver: r.deliver,
      };
    }
    case "caughtUp": {
      if (s.epoch !== null && s.epoch !== i.cursor.epoch) return startOver();
      const seq = s.epoch === null ? i.cursor.seq : Math.max(s.seq, i.cursor.seq);
      return {
        state: {
          ...s,
          epoch: i.cursor.epoch,
          seq,
          delivered: Math.max(s.delivered, seq),
          phase: "live",
        },
        deliver: [],
      };
    }
    case "live": {
      if (s.epoch === null || s.epoch !== i.epoch) return unchanged;
      const live = s.phase === "live";
      if (i.from > s.seq)
        return live
          ? { state: { ...s, phase: "replaying" }, deliver: [], resubscribe: true }
          : unchanged;
      const r = apply(s, i.changes, live ? "gap" : "stop");
      if (r.status === "reset") return startOver();
      if (r.status === "gap")
        return { state: { ...s, phase: "replaying" }, deliver: [], resubscribe: true };
      // A replaying reader that stopped at a delta keeps its cursor, so the replay restates that key.
      if (r.stopped)
        return { state: { ...s, keys: r.keys, delivered: r.delivered }, deliver: r.deliver };
      const seq = Math.max(s.seq, i.head);
      return {
        state: { ...s, keys: r.keys, seq, delivered: Math.max(r.delivered, seq) },
        deliver: r.deliver,
      };
    }
    case "reset": {
      const seq = i.replay === "full" ? 0 : i.cursor.seq;
      return {
        state: { epoch: i.cursor.epoch, seq, delivered: seq, phase: "replaying", keys: new Map() },
        deliver: [],
        resetConsumer: true,
      };
    }
    default:
      return assertNever(i, "ReaderInput");
  }
}
