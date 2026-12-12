// The client row feed: what a consumer of a followed scope sees, independent of the transport.
import type { Cancel, Json } from "@keel-kit/base";
import type { Change } from "./types.ts";

/** One delivered change as a row: an entry's body, or a delta's body carrying only the unseen text. */
export interface LogRow<B = Json> {
  seq: number;
  at: number;
  v: number;
  body: B;
}

export const FEED_PHASES: readonly ["replaying", "live", "offline"] = [
  "replaying",
  "live",
  "offline",
];
export type FeedPhase = (typeof FEED_PHASES)[number];

export interface LogFeedHandlers<B> {
  /** Rows in seq order, each once. */
  onRows(r: LogRow<B>[]): void;
  /** Drop everything held; the rows that follow start over. */
  onReset(): void;
  onPhase(p: FeedPhase): void;
}

export interface LogFeed<B = Json> {
  subscribe(h: LogFeedHandlers<B>): Cancel;
}

/** Maps changes step() delivered to rows, keeping the seq each was delivered with. */
export function changesToRows<B>(c: readonly Change<B>[]): LogRow<B>[] {
  return c.map((change) =>
    change.kind === "entry"
      ? { seq: change.entry.seq, at: change.entry.at, v: change.entry.v, body: change.entry.body }
      : { seq: change.seq, at: change.at, v: change.v, body: change.body },
  );
}
