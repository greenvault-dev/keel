// The client row feed: what a consumer of a followed scope sees, independent of the transport.
import type { Cancel, Json } from "@keel-kit/base";
import type { Change } from "./types.ts";

/**
 * One delivered change as a row: an entry's body, or a delta's body carrying only the unseen text. A keyed row
 * names its key and rev. A row of kind "delta" holds only the text that follows what its key's `field` held, so a
 * consumer appends it; any other row, one without `kind` included, is a whole value that replaces what its key
 * held. changesToRows always sets `kind`.
 */
export interface LogRow<B = Json> {
  seq: number;
  at: number;
  v: number;
  body: B;
  kind?: "entry" | "delta";
  key?: string;
  rev?: number;
  /** For a delta, the field its text extends; for an entry, the field its key was last extended on. */
  field?: string;
}

export const FEED_PHASES: readonly ["replaying", "live", "offline"] = [
  "replaying",
  "live",
  "offline",
];
export type FeedPhase = (typeof FEED_PHASES)[number];

/**
 * What the rows after a reset restate. "full": everything the feed follows, from its start. "none": only what
 * lands from the reset on; a view that shows older rows loads them with a page read (the transport's window).
 */
export interface FeedReset {
  replay: "full" | "none";
}

export interface LogFeedHandlers<B> {
  /** Rows in seq order, each once. */
  onRows(r: LogRow<B>[]): void;
  /** Drop everything held; the rows that follow start over, restating what `r.replay` says. */
  onReset(r: FeedReset): void;
  onPhase(p: FeedPhase): void;
}

export interface LogFeed<B = Json> {
  subscribe(h: LogFeedHandlers<B>): Cancel;
}

/**
 * Maps changes step() delivered to rows, keeping the seq each was delivered with, its kind, and an entry's key,
 * rev and field when it has them.
 */
export function changesToRows<B>(c: readonly Change<B>[]): LogRow<B>[] {
  return c.map((change): LogRow<B> => {
    if (change.kind === "delta")
      return {
        seq: change.seq,
        at: change.at,
        v: change.v,
        body: change.body,
        kind: "delta",
        key: change.key,
        rev: change.rev,
        field: change.field,
      };
    const { seq, at, v, body, key, rev, field } = change.entry;
    const row: LogRow<B> = { seq, at, v, body, kind: "entry" };
    if (key !== undefined) row.key = key;
    if (rev !== undefined) row.rev = rev;
    if (field !== undefined) row.field = field;
    return row;
  });
}
