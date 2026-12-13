// The only LogFeed fake: the test plays the follower and pushes rows, resets and phases.
import type { Cancel } from "@keel-kit/base";
import { InvariantError } from "@keel-kit/result";
import type { FeedPhase, FeedReset, LogFeed, LogFeedHandlers, LogRow } from "../feed.ts";

export interface MemoryLogFeed<B> extends LogFeed<B> {
  /** Delivers rows to every subscriber. Seqs must rise past every row pushed since the last reset. */
  push(rows: LogRow<B>[]): void;
  /** Delivers onReset to every subscriber (default `{ replay: "full" }`); seqs may start over. */
  reset(r?: FeedReset): void;
  /** Delivers onPhase to every subscriber. */
  phase(p: FeedPhase): void;
  /** The number of current subscribers. */
  readonly subscribers: number;
}

/**
 * A LogFeed driven by the test. Delivery is synchronous. Like a real feed, it holds the rows pushed since the
 * last reset: a late subscriber gets the current phase, then those rows, then what follows.
 */
export function memoryLogFeed<B>(): MemoryLogFeed<B> {
  const subs = new Set<LogFeedHandlers<B>>();
  let last: number | undefined;
  let held: LogRow<B>[] = [];
  let current: FeedPhase | undefined;
  const copies = (rows: readonly LogRow<B>[]): LogRow<B>[] => rows.map((r) => ({ ...r }));
  return {
    subscribe(h): Cancel {
      // A wrapper per call, so subscribing the same handlers twice gives two subscriptions.
      const sub: LogFeedHandlers<B> = {
        onRows: (r) => h.onRows(r),
        onReset: (r) => h.onReset(r),
        onPhase: (p) => h.onPhase(p),
      };
      subs.add(sub);
      if (current !== undefined) sub.onPhase(current);
      if (held.length > 0) sub.onRows(copies(held));
      return () => {
        subs.delete(sub);
      };
    },
    push(rows) {
      let next = last;
      for (const row of rows) {
        if (next !== undefined && row.seq <= next)
          throw new InvariantError(`row seq ${row.seq} does not rise past ${next}`);
        next = row.seq;
      }
      last = next;
      if (rows.length === 0) return;
      held.push(...copies(rows));
      for (const sub of Array.from(subs)) sub.onRows(copies(rows));
    },
    reset(r = { replay: "full" }) {
      last = undefined;
      held = [];
      for (const sub of Array.from(subs)) sub.onReset({ ...r });
    },
    phase(p) {
      current = p;
      for (const sub of Array.from(subs)) sub.onPhase(p);
    },
    get subscribers() {
      return subs.size;
    },
  };
}
