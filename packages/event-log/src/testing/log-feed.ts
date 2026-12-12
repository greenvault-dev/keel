// The only LogFeed fake: the test plays the follower and pushes rows, resets and phases.
import type { Cancel } from "@keel-kit/base";
import { InvariantError } from "@keel-kit/result";
import type { FeedPhase, LogFeed, LogFeedHandlers, LogRow } from "../feed.ts";

export interface MemoryLogFeed<B> extends LogFeed<B> {
  /** Delivers rows to every subscriber. Seqs must rise past every row pushed since the last reset. */
  push(rows: LogRow<B>[]): void;
  /** Delivers onReset to every subscriber; seqs may start over. */
  reset(): void;
  /** Delivers onPhase to every subscriber. */
  phase(p: FeedPhase): void;
  /** The number of current subscribers. */
  readonly subscribers: number;
}

/** A LogFeed driven by the test. Delivery is synchronous; late subscribers get only what follows. */
export function memoryLogFeed<B>(): MemoryLogFeed<B> {
  const subs = new Set<LogFeedHandlers<B>>();
  let last: number | undefined;
  return {
    subscribe(h): Cancel {
      // A wrapper per call, so subscribing the same handlers twice gives two subscriptions.
      const sub: LogFeedHandlers<B> = {
        onRows: (r) => h.onRows(r),
        onReset: () => h.onReset(),
        onPhase: (p) => h.onPhase(p),
      };
      subs.add(sub);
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
      for (const sub of Array.from(subs)) sub.onRows([...rows]);
    },
    reset() {
      last = undefined;
      for (const sub of Array.from(subs)) sub.onReset();
    },
    phase(p) {
      for (const sub of Array.from(subs)) sub.onPhase(p);
    },
    get subscribers() {
      return subs.size;
    },
  };
}
