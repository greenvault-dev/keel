// The hub contract: createEventLog over an implementation's store and wakeups, on base's fake clock.
import { fakeClock } from "@keel-kit/base/testing/clock";
import { type CaseContext, type Contract, defineContract } from "@keel-kit/contract-kit";
import { createEventLog, type EventLog, type SubscriberCloseReason } from "../hub.ts";
import { createSink } from "../sink.ts";
import type {
  Frame,
  LogStore,
  StoreConfig,
  TypedBody,
  Wakeups,
  Write,
  WriteOutcome,
} from "../types.ts";
import { ALL, contractConfig, deferred, note, until } from "./support.ts";

/** A store and its wakeups, with a second writer that plays another process. */
export interface HubSubject {
  readonly store: LogStore;
  readonly wakeups: Wakeups;
  /**
   * Writes as another process would: to the same storage, without the hub. The wake follows, unless
   * `lost`, which plays a notification that never arrives.
   */
  remoteWrite(scope: string, w: readonly Write[], o?: { lost?: boolean }): Promise<WriteOutcome>;
  /** Makes the wakeups report a reconnect, as after a dropped notification connection. */
  reconnect(): Promise<void>;
  /** Resolves once every wake owed for the writes so far has been delivered to the wakeups' handler. */
  settle(): Promise<void>;
}

export type HubFactory = (cfg: StoreConfig<TypedBody>) => HubSubject | Promise<HubSubject>;

const SCOPE = "contract-hub";
const MAX_QUEUED = 4;

type Event = { frame: Frame } | { ephemeral: TypedBody } | { closed: SubscriberCloseReason };

interface Collector {
  readonly events: Event[];
  readonly frames: () => Frame[];
  readonly handlers: {
    frame(f: Frame): void;
    ephemeral(b: TypedBody): void;
    closed(r: SubscriberCloseReason): void;
  };
  waitFor(ready: () => boolean): Promise<void>;
}

function collector(ctx: CaseContext): Collector {
  const events: Event[] = [];
  const checks = new Set<() => void>();
  const push = (e: Event): void => {
    events.push(e);
    for (const probe of Array.from(checks)) probe();
  };
  return {
    events,
    frames: () => events.flatMap((e) => ("frame" in e ? [e.frame] : [])),
    handlers: {
      frame: (f) => push({ frame: f }),
      ephemeral: (b) => push({ ephemeral: b }),
      closed: (r) => push({ closed: r }),
    },
    waitFor: (ready) => until(ctx, ready, checks),
  };
}

let markers = 0;

/** Publishes a marker and waits for it: everything the hub queued before it has been delivered. */
async function marker(hub: EventLog, c: Collector): Promise<void> {
  markers += 1;
  const text = `marker-${markers}`;
  hub.publish(SCOPE, note(text));
  await c.waitFor(() =>
    c.events.some((e) => "ephemeral" in e && Reflect.get(e.ephemeral, "text") === text),
  );
}

function seqsOf(frames: readonly Frame[]): number[] {
  return frames.flatMap((f) => f.changes.map((c) => (c.kind === "entry" ? c.entry.seq : c.seq)));
}

/** Every frame starts at or before the previous frame's head (the first at or before `start`). */
function contiguous(frames: readonly Frame[], start: number): boolean {
  let head = start;
  for (const f of frames) {
    if (f.from > head) return false;
    head = Math.max(head, f.head);
  }
  return true;
}

async function setUp(
  factory: HubFactory,
  ctx: CaseContext,
): Promise<{ hub: EventLog; subject: HubSubject }> {
  const { cfg } = contractConfig();
  const subject = await factory(cfg);
  const hub = createEventLog({
    reader: subject.store,
    writer: subject.store,
    wakeups: subject.wakeups,
    clock: fakeClock(),
    maxQueued: MAX_QUEUED,
    readPage: { limit: 100, maxBytes: ALL.maxBytes },
  });
  await hub.start();
  ctx.onCleanup(() => hub.stop());
  return { hub, subject };
}

const append = (text: string): Write[] => [{ op: "append", body: note(text) }];

export const hubContract: Contract<HubFactory> = defineContract<HubFactory>("event-log hub", [
  {
    name: "ready, then a read up to its head, loses nothing",
    async run(factory, ctx) {
      const { hub } = await setUp(factory, ctx);
      await hub.write(SCOPE, append("1"));
      const c = collector(ctx);
      const sub = hub.subscribe(SCOPE, c.handlers);
      ctx.onCleanup(sub);
      const racing = hub.write(SCOPE, append("2"));
      const ready = await sub.ready;
      await racing;
      await hub.write(SCOPE, append("3"));
      await marker(hub, c);
      const replay = await hub.read(SCOPE, 0, ALL);
      const held = replay.entries.filter((e) => e.seq <= ready.seq).map((e) => e.seq);
      const all = new Set([...held, ...seqsOf(c.frames())]);
      ctx.equal(
        [...all].toSorted((a, b) => a - b),
        [1, 2, 3],
        "every seq is read or framed",
      );
      ctx.equal(contiguous(c.frames(), ready.seq), true, "no frame starts past the previous head");
    },
  },
  {
    name: "each subscriber gets one frame per write, with an extend as a delta",
    async run(factory, ctx) {
      const { hub } = await setUp(factory, ctx);
      const a = collector(ctx);
      const b = collector(ctx);
      const subA = hub.subscribe(SCOPE, a.handlers);
      const subB = hub.subscribe(SCOPE, b.handlers);
      ctx.onCleanup(subA);
      ctx.onCleanup(subB);
      await subA.ready;
      await subB.ready;
      await hub.write(SCOPE, [{ op: "extend", key: "k", field: "text", body: note("Hel") }]);
      await hub.write(SCOPE, [{ op: "extend", key: "k", field: "text", body: note("lo") }]);
      await marker(hub, a);
      await marker(hub, b);
      for (const [label, c] of [
        ["a", a],
        ["b", b],
      ] as const) {
        const frames = c.frames();
        ctx.equal(
          frames.map((f) => [f.from, f.head]),
          [
            [0, 1],
            [1, 2],
          ],
          `${label} frames`,
        );
        ctx.equal(
          frames.map((f) => f.changes.map((x) => x.kind)),
          [["entry"], ["delta"]],
          `${label} kinds`,
        );
        const delta = frames[1]?.changes[0];
        ctx.equal(
          delta?.kind === "delta" ? [delta.rev, delta.body] : [],
          [2, note("lo")],
          `${label} delta`,
        );
      }
    },
  },
  {
    name: "an announce after a racing remote write re-reads before it fans out",
    async run(factory, ctx) {
      const { hub, subject } = await setUp(factory, ctx);
      const c = collector(ctx);
      const sub = hub.subscribe(SCOPE, c.handlers);
      ctx.onCleanup(sub);
      const ready = await sub.ready;
      await subject.remoteWrite(SCOPE, append("remote"), { lost: true });
      await hub.write(SCOPE, append("local"));
      await marker(hub, c);
      ctx.equal(contiguous(c.frames(), ready.seq), true, "no frame starts past the previous head");
      ctx.equal(seqsOf(c.frames()), [1, 2], "both writes, in order, once");
    },
  },
  {
    name: "a wake for a seq already fanned out sends nothing",
    async run(factory, ctx) {
      const { hub, subject } = await setUp(factory, ctx);
      const c = collector(ctx);
      const sub = hub.subscribe(SCOPE, c.handlers);
      ctx.onCleanup(sub);
      await sub.ready;
      await hub.write(SCOPE, append("local"));
      await subject.settle();
      await marker(hub, c);
      ctx.equal(c.frames().length, 1, "one frame for the local write");
      await subject.remoteWrite(SCOPE, append("remote"));
      await subject.settle();
      await marker(hub, c);
      ctx.equal(seqsOf(c.frames()), [1, 2], "the remote write arrives once");
    },
  },
  {
    name: "a subscriber that falls maxQueued behind is dropped; the others are not",
    async run(factory, ctx) {
      const { hub } = await setUp(factory, ctx);
      const fast = collector(ctx);
      const closed: SubscriberCloseReason[] = [];
      let calls = 0;
      const stall = new Promise<void>((resolve) => ctx.onCleanup(resolve));
      const slow = hub.subscribe(SCOPE, {
        frame: () => {
          calls += 1;
          return stall;
        },
        closed: (r) => closed.push(r),
      });
      const subFast = hub.subscribe(SCOPE, fast.handlers);
      ctx.onCleanup(slow);
      ctx.onCleanup(subFast);
      await slow.ready;
      await subFast.ready;
      for (let i = 1; i <= MAX_QUEUED; i += 1) await hub.write(SCOPE, append(`${i}`));
      await marker(hub, fast);
      ctx.equal(closed, [], `holding ${MAX_QUEUED} frames`);
      await hub.write(SCOPE, append("one more"));
      await marker(hub, fast);
      ctx.equal(closed, ["dropped"], "dropped by the next frame");
      ctx.equal(calls, 1, "the stalled handler saw only its first frame");
      ctx.equal(fast.frames().length, MAX_QUEUED + 1, "the fast subscriber got every frame");
    },
  },
  {
    name: "a subscriber whose handler throws is closed as failed; the others are not",
    async run(factory, ctx) {
      const { hub } = await setUp(factory, ctx);
      const other = collector(ctx);
      const closed: SubscriberCloseReason[] = [];
      const broken = hub.subscribe(SCOPE, {
        frame: () => {
          throw new Error("handler bug");
        },
        closed: (r) => closed.push(r),
      });
      const subOther = hub.subscribe(SCOPE, other.handlers);
      ctx.onCleanup(broken);
      ctx.onCleanup(subOther);
      await broken.ready;
      await subOther.ready;
      await hub.write(SCOPE, append("1"));
      await hub.write(SCOPE, append("2"));
      await marker(hub, other);
      ctx.equal(closed, ["failed"], "failed, not dropped");
      ctx.equal(seqsOf(other.frames()), [1, 2], "the other subscriber got every frame");
    },
  },
  {
    name: "a reconnect re-reads what a lost wake missed",
    async run(factory, ctx) {
      const { hub, subject } = await setUp(factory, ctx);
      const c = collector(ctx);
      const sub = hub.subscribe(SCOPE, c.handlers);
      ctx.onCleanup(sub);
      await sub.ready;
      await subject.remoteWrite(SCOPE, append("lost"), { lost: true });
      await subject.reconnect();
      await subject.settle();
      await c.waitFor(() => seqsOf(c.frames()).includes(1));
      ctx.equal(seqsOf(c.frames()), [1], "frames");
    },
  },
  {
    name: "a hub that is behind fans out the collapsed re-read: a superseded revision is never framed",
    async run(factory, ctx) {
      const { hub, subject } = await setUp(factory, ctx);
      const c = collector(ctx);
      const sub = hub.subscribe(SCOPE, c.handlers);
      ctx.onCleanup(sub);
      const ready = await sub.ready;
      await subject.remoteWrite(SCOPE, [{ op: "upsert", key: "k", body: note("first") }], {
        lost: true,
      });
      await subject.remoteWrite(SCOPE, [{ op: "upsert", key: "k", body: note("second") }], {
        lost: true,
      });
      await subject.remoteWrite(SCOPE, append("other"), { lost: true });
      await subject.reconnect();
      await subject.settle();
      await c.waitFor(() => c.frames().some((f) => f.head >= 3));
      ctx.equal(seqsOf(c.frames()), [2, 3], "seq 1 was superseded before the re-read");
      ctx.equal(contiguous(c.frames(), ready.seq), true, "no frame starts past the previous head");
      const k = c.frames().flatMap((f) => f.changes.filter((x) => x.kind === "entry"));
      ctx.equal(
        k.map((x) => (x.kind === "entry" ? x.entry.body : null)),
        [note("second"), note("other")],
        "the latest value of each key",
      );
    },
  },
  {
    name: "onSubscribers reports each count change",
    async run(factory, ctx) {
      const { hub } = await setUp(factory, ctx);
      const counts: [string, number][] = [];
      const stop = hub.onSubscribers((scope, n) => counts.push([scope, n]));
      ctx.onCleanup(stop);
      const a = hub.subscribe(SCOPE, { frame: () => {} });
      const b = hub.subscribe(SCOPE, { frame: () => {} });
      await a.ready;
      await b.ready;
      a();
      a();
      b();
      ctx.equal(
        counts,
        [
          [SCOPE, 1],
          [SCOPE, 2],
          [SCOPE, 1],
          [SCOPE, 0],
        ],
        "counts",
      );
    },
  },
  {
    name: "a publish after an awaited write arrives after that write's frame",
    async run(factory, ctx) {
      const { hub, subject } = await setUp(factory, ctx);
      const c = collector(ctx);
      const sub = hub.subscribe(SCOPE, c.handlers);
      ctx.onCleanup(sub);
      await sub.ready;
      await subject.remoteWrite(SCOPE, append("behind"), { lost: true });
      await hub.write(SCOPE, append("written"));
      hub.publish(SCOPE, note("ephemeral"));
      await c.waitFor(() => c.events.some((e) => "ephemeral" in e));
      const framed = c.events.findIndex((e) => "frame" in e && e.frame.head >= 2);
      const published = c.events.findIndex((e) => "ephemeral" in e);
      ctx.equal(framed >= 0 && framed < published, true, "frame first");
    },
  },
  {
    name: "a beforeWrite hook flushes before another sink's write",
    async run(factory, ctx) {
      const { hub } = await setUp(factory, ctx);
      const mine = createSink(hub, SCOPE);
      const other = createSink(hub, SCOPE);
      const buffered = [note("buffered")];
      ctx.onCleanup(
        mine.beforeWrite(async () => {
          const pending = buffered.splice(0);
          if (pending.length > 0) await mine.write(pending);
        }),
      );
      await other.write([note("other")]);
      const page = await hub.read(SCOPE, 0, ALL);
      ctx.equal(
        page.entries.map((e) => [e.seq, e.body]),
        [
          [1, note("buffered")],
          [2, note("other")],
        ],
        "order",
      );
    },
  },
  {
    name: "a beforeWrite hook in flight holds back every other sink's write until it flushed",
    async run(factory, ctx) {
      const { hub } = await setUp(factory, ctx);
      const mine = createSink(hub, SCOPE);
      const first = createSink(hub, SCOPE);
      const second = createSink(hub, SCOPE);
      const buffered = [note("buffered")];
      const entered = deferred();
      const gate = deferred();
      ctx.onCleanup(() => gate.resolve());
      ctx.onCleanup(
        mine.beforeWrite(async () => {
          entered.resolve();
          await gate.promise;
          const pending = buffered.splice(0);
          if (pending.length > 0) await mine.write(pending);
        }),
      );
      const one = first.write([note("first")]);
      await entered.promise;
      let secondDone = false;
      const two = second.write([note("second")]).finally(() => {
        secondDone = true;
      });
      // Give the second write every chance to land early: reads pass through the same store.
      for (let i = 0; i < 10; i += 1) await hub.read(SCOPE, 0, ALL);
      ctx.equal([secondDone, (await hub.head(SCOPE)).seq], [false, 0], "held while the hook runs");
      gate.resolve();
      await Promise.all([one, two]);
      const page = await hub.read(SCOPE, 0, ALL);
      ctx.equal(page.entries[0]?.body, note("buffered"), "the flushed body lands first");
      ctx.equal(
        page.entries
          .slice(1)
          .map((e) => String(Reflect.get(e.body, "text")))
          .toSorted((x, y) => x.localeCompare(y)),
        ["first", "second"],
        "then both writes",
      );
    },
  },
  {
    name: "a beforeWrite hook never runs before its own sink's write",
    async run(factory, ctx) {
      const { hub } = await setUp(factory, ctx);
      const mine = createSink(hub, SCOPE);
      let runs = 0;
      ctx.onCleanup(
        mine.beforeWrite(async () => {
          runs += 1;
        }),
      );
      await mine.write([note("own")]);
      await mine.prepare();
      ctx.equal(runs, 0, "runs");
      ctx.equal((await hub.head(SCOPE)).seq, 1, "landed");
    },
  },
  {
    name: "a reset closes subscribers with reset, a drop with gone",
    async run(factory, ctx) {
      const { hub } = await setUp(factory, ctx);
      const a = collector(ctx);
      const subA = hub.subscribe(SCOPE, a.handlers);
      ctx.onCleanup(subA);
      await subA.ready;
      await hub.write(SCOPE, append("1"));
      await hub.resetScope(SCOPE);
      await a.waitFor(() => a.events.some((e) => "closed" in e));
      ctx.equal(
        a.events.flatMap((e) => ("closed" in e ? [e.closed] : [])),
        ["reset"],
        "reset",
      );
      const b = collector(ctx);
      const subB = hub.subscribe(SCOPE, b.handlers);
      ctx.onCleanup(subB);
      await subB.ready;
      await hub.dropScope(SCOPE);
      await b.waitFor(() => b.events.some((e) => "closed" in e));
      ctx.equal(
        b.events.flatMap((e) => ("closed" in e ? [e.closed] : [])),
        ["gone"],
        "gone",
      );
    },
  },
]);
