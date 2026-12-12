// The LogFeed contract: what every feed, the memory fake and the transport's own, shows its consumer.
import type { Json } from "@keel-kit/base";
import { type Contract, defineContract } from "@keel-kit/contract-kit";
import type { FeedPhase, LogFeed, LogFeedHandlers, LogRow } from "../feed.ts";

/** A feed and the means to make things happen behind it; each call resolves once it was delivered. */
export interface LogFeedHarness<B> {
  feed: LogFeed<B>;
  push(rows: LogRow<B>[]): Promise<void>;
  reset(): Promise<void>;
  phase(p: FeedPhase): Promise<void>;
}

type Seen = { rows: LogRow[] } | { reset: true } | { phase: FeedPhase };

function watcher(): { seen: Seen[]; handlers: LogFeedHandlers<Json>; seqs(): number[] } {
  const seen: Seen[] = [];
  return {
    seen,
    handlers: {
      onRows: (rows) => seen.push({ rows }),
      onReset: () => seen.push({ reset: true }),
      onPhase: (phase) => seen.push({ phase }),
    },
    seqs: () => seen.flatMap((s) => ("rows" in s ? s.rows.map((r) => r.seq) : [])),
  };
}

const row = (seq: number): LogRow => ({
  seq,
  at: 1_000 + seq,
  v: 1,
  body: { type: "test.note", text: `row ${seq}` },
});

export const logFeedContract: Contract<LogFeedHarness<Json>> = defineContract<LogFeedHarness<Json>>(
  "event-log feed",
  [
    {
      name: "rows arrive in seq order",
      async run(h, ctx) {
        const w = watcher();
        ctx.onCleanup(h.feed.subscribe(w.handlers));
        await h.push([row(1), row(2)]);
        await h.push([row(3)]);
        ctx.equal(w.seqs(), [1, 2, 3], "seqs");
        ctx.equal(
          w.seen.flatMap((s) => ("rows" in s ? s.rows : [])),
          [row(1), row(2), row(3)],
          "rows",
        );
      },
    },
    {
      name: "each row arrives once",
      async run(h, ctx) {
        const w = watcher();
        ctx.onCleanup(h.feed.subscribe(w.handlers));
        await h.push([row(1), row(2), row(3)]);
        await h.push([row(4), row(5)]);
        const seqs = w.seqs();
        ctx.equal(seqs.length, new Set(seqs).size, "no seq twice");
        ctx.equal(seqs, [1, 2, 3, 4, 5], "all of them");
      },
    },
    {
      name: "onReset arrives before the rows that follow it",
      async run(h, ctx) {
        const w = watcher();
        ctx.onCleanup(h.feed.subscribe(w.handlers));
        await h.push([row(1), row(2)]);
        await h.reset();
        await h.push([row(1)]);
        const reset = w.seen.findIndex((s) => "reset" in s);
        const after = w.seen.findLastIndex((s) => "rows" in s);
        ctx.equal(reset >= 0 && reset < after, true, "reset first");
        const last = w.seen[after];
        ctx.equal(
          last !== undefined && "rows" in last ? last.rows : [],
          [row(1)],
          "rows after the reset",
        );
      },
    },
    {
      name: "onPhase reports replaying, then live",
      async run(h, ctx) {
        const w = watcher();
        ctx.onCleanup(h.feed.subscribe(w.handlers));
        await h.phase("replaying");
        await h.phase("live");
        const phases = w.seen.flatMap((s) => ("phase" in s ? [s.phase] : []));
        const replaying = phases.indexOf("replaying");
        ctx.equal(
          replaying >= 0 && phases.lastIndexOf("live") > replaying,
          true,
          `phases ${phases.join(",")}`,
        );
        ctx.equal(phases.at(-1), "live", "ends live");
      },
    },
    {
      name: "Cancel stops delivery",
      async run(h, ctx) {
        const w = watcher();
        const cancel = h.feed.subscribe(w.handlers);
        await h.push([row(1)]);
        cancel();
        await h.push([row(2)]);
        ctx.equal(w.seqs(), [1], "seqs");
      },
    },
    {
      name: "a second subscriber gets the same rows",
      async run(h, ctx) {
        const a = watcher();
        const b = watcher();
        ctx.onCleanup(h.feed.subscribe(a.handlers));
        ctx.onCleanup(h.feed.subscribe(b.handlers));
        await h.push([row(1), row(2)]);
        await h.push([row(3)]);
        ctx.equal(b.seqs(), a.seqs(), "same seqs");
        ctx.equal(a.seqs(), [1, 2, 3], "all rows");
      },
    },
  ],
);
