// The writer rules as one pure function, so every store lands a batch the same way.
import { jsonEqual } from "@keel-kit/base";
import { InvariantError } from "@keel-kit/result";
import { fieldText } from "./json.ts";
import { checkBodyText, checkName } from "./page.ts";
import { isTombstone, logEventTypes, tombstone } from "./registry.ts";
import type { Change, Entry, TypedBody, Write } from "./types.ts";

/**
 * What a store keeps of a keyed entry that prune removed, until the key lands again: its rev and pos,
 * so the key's rev keeps rising and its pos never moves, and whether it was a tombstone.
 */
export interface PrunedKey {
  rev: number;
  pos: number;
  removed: boolean;
}

export interface PlanInput<B extends TypedBody> {
  writes: readonly Write<B>[];
  /** The stored entry of a key the writes name, tombstone included; undefined when none is stored. */
  held(key: string): Entry<B> | undefined;
  /** For a key with no stored entry: what prune left of it, or undefined when it never landed. */
  pruned(key: string): PrunedKey | undefined;
  /** The scope's last seq before the batch. */
  seq: number;
  /** The batch's time, epoch ms. */
  at: number;
  versionOf(body: B): number;
}

export interface PlannedWrites<B> {
  /** The seq each write took, null for a no-op or a write superseded later in the batch. */
  seqs: (number | null)[];
  /** The entries to store, in seq order; each replaces the stored entry of its key. */
  entries: Entry<B>[];
  /** The changes of the batch, in seq order: an extend of an extended key is a delta. */
  changes: Change<B>[];
  /** The scope's last seq after the batch. */
  seq: number;
}

interface KeyWork<B> {
  readonly original: Entry<B> | undefined;
  readonly pruned: PrunedKey | undefined;
  value: B | undefined;
  field: string | undefined;
  last: number;
  /** Every write was an extend of the field the stored, live entry was extended on. */
  pureExtend: boolean;
  text: string;
  extendBody: B | undefined;
}

/**
 * Throws for the body of a write the log refuses, whether or not it would land: an untyped body, one of
 * the log's own `log.` types or one holding a string with U+0000 or a lone surrogate (InvariantError), or
 * a type versionOf does not know (versionOf's throw). A handler that takes writes from outside checks
 * them with this, or a whole batch with checkWrites, before it writes; `what` names the write in the
 * message.
 */
export function checkWriteBody<B extends TypedBody>(
  body: B,
  versionOf: (b: B) => number,
  what = "a write",
): void {
  if (typeof body !== "object" || body === null || typeof body.type !== "string")
    throw new InvariantError(`${what} has no typed body`);
  if (body.type.startsWith(logEventTypes.prefix))
    throw new InvariantError(`${what} uses the reserved type "${body.type}"`);
  versionOf(body);
  checkBodyText(body, `the body of ${what}`);
}

/**
 * Throws for a batch the log refuses, before anything of it lands and whatever the scope holds: a key that
 * is not a name (checkName), an extend of no field, of `type` or of a field its body lacks as text, and
 * every body checkWriteBody refuses. planWrites runs it first; a store that plans its writes another way
 * runs it before it touches storage.
 */
export function checkWrites<B extends TypedBody>(
  writes: readonly Write<B>[],
  versionOf: (b: B) => number,
): void {
  writes.forEach((w, i) => {
    if (w.op !== "append") checkName(w.key, `the key of write ${i}`);
    if (w.op === "remove") return;
    checkWriteBody(w.body, versionOf, `write ${i}`);
    if (w.op !== "extend") return;
    if (w.field.length === 0 || w.field === "type")
      throw new InvariantError(`write ${i} extends the field "${w.field}"`);
    if (fieldText(w.body, w.field) === undefined)
      throw new InvariantError(`write ${i} extends "${w.field}", which its body lacks as text`);
  });
}

function extended<B extends TypedBody>(value: B, field: string, text: string): B {
  return { ...value, [field]: text };
}

/**
 * Lands a batch on the held entries: each landing write takes the next seq, a no-op takes none, and a
 * key written twice lands only its last version, at the position of its last write. Throws as
 * checkWrites does, for every write of the batch, superseded ones included, and InvariantError for an
 * extend of a held field that holds no text. A key prune removed continues from its PrunedKey.
 */
export function planWrites<B extends TypedBody>(o: PlanInput<B>): PlannedWrites<B> {
  // Every log holds tombstones beside its own bodies; the body type parameter does not name them, so
  // a tombstone travels as a B and readers recognise it with isTombstone.
  const tombstoneBody = (key: string): B => {
    const body: unknown = tombstone(key);
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- tombstones are the one body outside B
    return body as B;
  };
  checkWrites(o.writes, (b: B): number => o.versionOf(b));
  const keys = new Map<string, KeyWork<B>>();
  const appends: { index: number; body: B }[] = [];
  o.writes.forEach((w, i) => {
    if (w.op === "append") {
      appends.push({ index: i, body: w.body });
      return;
    }
    let work = keys.get(w.key);
    if (work === undefined) {
      const original = o.held(w.key);
      const live = original !== undefined && !isTombstone(original.body);
      work = {
        original,
        pruned: original === undefined ? o.pruned(w.key) : undefined,
        value: live ? original.body : undefined,
        field: live ? original.field : undefined,
        last: i,
        pureExtend: live && original.field !== undefined,
        text: "",
        extendBody: undefined,
      };
      keys.set(w.key, work);
    }
    work.last = i;
    switch (w.op) {
      case "upsert":
        work.value = w.body;
        work.field = undefined;
        work.pureExtend = false;
        return;
      case "remove":
        work.value = undefined;
        work.field = undefined;
        work.pureExtend = false;
        return;
      case "extend": {
        // checkWrites made sure the body holds the field as text.
        const text = fieldText(w.body, w.field) ?? "";
        if (work.value === undefined) {
          work.value = w.body;
          work.pureExtend = false;
        } else {
          const present: unknown = Reflect.get(work.value, w.field);
          if (present !== undefined && typeof present !== "string")
            throw new InvariantError(`write ${i} extends "${w.field}", which holds no text`);
          work.value = extended(work.value, w.field, (present ?? "") + text);
          if (work.original?.field !== w.field) work.pureExtend = false;
        }
        work.field = w.field;
        work.text += text;
        work.extendBody = w.body;
        return;
      }
    }
  });

  const landings: { index: number; body?: B; key?: string }[] = [...appends];
  for (const [key, work] of keys) {
    const original = work.original;
    const before = original !== undefined && !isTombstone(original.body) ? original : undefined;
    // A remove of a key whose live entry was pruned still lands, so a reader holding it clears it.
    const prunedLive = work.pruned !== undefined && !work.pruned.removed;
    if (work.value === undefined && before === undefined && !prunedLive) continue;
    if (
      work.value !== undefined &&
      before !== undefined &&
      jsonEqual(work.value, before.body) &&
      o.versionOf(work.value) === before.v
    )
      continue;
    landings.push({ index: work.last, key });
  }
  landings.sort((a, b) => a.index - b.index);

  const seqs: (number | null)[] = o.writes.map(() => null);
  const entries: Entry<B>[] = [];
  const changes: Change<B>[] = [];
  let seq = o.seq;
  for (const landing of landings) {
    seq += 1;
    seqs[landing.index] = seq;
    if (landing.key === undefined) {
      const body = landing.body;
      if (body === undefined) throw new InvariantError("an append landing lost its body");
      const entry: Entry<B> = { seq, pos: seq, at: o.at, v: o.versionOf(body), body };
      entries.push(entry);
      changes.push({ kind: "entry", entry });
      continue;
    }
    const key = landing.key;
    const work = keys.get(key);
    if (work === undefined) throw new InvariantError("a keyed landing lost its key");
    const rev = (work.original?.rev ?? work.pruned?.rev ?? 0) + 1;
    const pos = work.original?.pos ?? work.pruned?.pos ?? seq;
    const body = work.value ?? tombstoneBody(key);
    const entry: Entry<B> = { seq, pos, at: o.at, v: o.versionOf(body), body, key, rev };
    if (work.field !== undefined) entry.field = work.field;
    entries.push(entry);
    if (work.pureExtend && work.field !== undefined && work.extendBody !== undefined) {
      const delta = extended(work.extendBody, work.field, work.text);
      changes.push({
        kind: "delta",
        key,
        seq,
        at: o.at,
        v: o.versionOf(delta),
        rev,
        field: work.field,
        body: delta,
      });
    } else changes.push({ kind: "entry", entry });
  }
  return { seqs, entries, changes, seq };
}
