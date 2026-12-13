import { type BackoffPolicy, backoffDelay } from "@keel-kit/base";
import { fakeClock } from "@keel-kit/base/testing/clock";
import { seededRandom } from "@keel-kit/base/testing/random";
import type { Change, Cursor, TypedBody } from "@keel-kit/event-log";
import type { LogRow } from "@keel-kit/event-log/feed";
import { describe, expect, it } from "vitest";
import {
  type Connection,
  type ConnectionEnd,
  createLogFeed,
  type FollowPhase,
  follow,
  type LogTransport,
  minCursor,
} from "../src/client.ts";
import type { From, ServerMessage } from "../src/wire.ts";
import { note, setup, sseRig, wsRig } from "./support.ts";

interface Scripted {
  readonly from: From;
  send(m: ServerMessage): void;
  end(e?: ConnectionEnd): void;
  closed: boolean;
}

/** A transport the test plays: each open is recorded, and the test sends its messages. */
function scripted(o?: { autoDrop?: boolean }): { transport: LogTransport; opens: Scripted[] } {
  const opens: Scripted[] = [];
  return {
    opens,
    transport: {
      open(_scope, from): Connection {
        const onMessage: ((m: ServerMessage) => void)[] = [];
        const onEnd: ((e: ConnectionEnd) => void)[] = [];
        const s: Scripted = {
          from,
          closed: false,
          send: (m) => {
            for (const fn of onMessage) fn(m);
          },
          end: (e = { reason: "dropped" }) => {
            for (const fn of onEnd) fn(e);
          },
        };
        opens.push(s);
        if (o?.autoDrop === true) queueMicrotask(() => s.end());
        return {
          onMessage: (fn) => void onMessage.push(fn),
          onEnd: (fn) => void onEnd.push(fn),
          close: () => {
            s.closed = true;
          },
        };
      },
    },
  };
}

const EPOCH = "aaaa";
const entry = (seq: number, text: string, key?: string): Change => ({
  kind: "entry",
  entry: {
    seq,
    pos: seq,
    at: 1,
    v: 1,
    body: note(text),
    ...(key === undefined ? {} : { key, rev: 1 }),
  },
});

function base(transport: LogTransport, from: From = null) {
  const clock = fakeClock();
  const changes: Change[] = [];
  const phases: FollowPhase[] = [];
  const closed: string[] = [];
  const resets: unknown[] = [];
  return {
    clock,
    changes,
    phases,
    closed,
    resets,
    options: {
      transport,
      scope: "s",
      from,
      backoff: { baseMs: 100, maxMs: 1_000, jitter: "none" } as BackoffPolicy,
      clock,
      random: seededRandom(1),
      onChanges: (c: Change[]) => void changes.push(...c),
      onReset: (r: unknown) => void resets.push(r),
      onPhase: (p: FollowPhase) => void phases.push(p),
      onClosed: (r: string) => void closed.push(r),
    },
  };
}

describe("follow", () => {
  it("reconnects on the backoff schedule and gives up after the policy's attempts", async () => {
    const { transport, opens } = scripted({ autoDrop: true });
    const policy: BackoffPolicy = { baseMs: 100, maxMs: 1_000, jitter: "full", maxAttempts: 5 };
    const b = base(transport);
    const at: number[] = [];
    const counting: LogTransport = {
      open: (scope, from) => {
        at.push(b.clock.now());
        return transport.open(scope, from);
      },
    };
    follow({ ...b.options, transport: counting, backoff: policy, random: seededRandom(7) });
    await b.clock.advance(10_000);
    const random = seededRandom(7);
    const expected = [0];
    for (let n = 1; n < 5; n++)
      expected.push((expected.at(-1) ?? 0) + (backoffDelay(policy, n, random) ?? 0));
    expect(at).toEqual(expected);
    expect(opens).toHaveLength(5);
    expect(b.closed).toEqual(["unavailable"]);
    expect(b.phases).toContain("backing_off");
    expect(b.phases.at(-1)).toBe("closed");
  });

  it("reports connecting through onPhase first, then replaying and live", async () => {
    const { transport, opens } = scripted();
    const b = base(transport);
    follow(b.options);
    opens[0]?.send({ t: "hello", wire: 1 });
    opens[0]?.send({ t: "caughtUp", cursor: { epoch: EPOCH, seq: 0 } });
    await b.clock.advance(0);
    expect(b.phases).toEqual(["connecting", "replaying", "live"]);
  });

  it("resubscribes once per gap, from its cursor, and ignores the replaced connection", async () => {
    const { transport, opens } = scripted();
    const b = base(transport);
    follow(b.options);
    const [first] = opens;
    first?.send({ t: "hello", wire: 1 });
    first?.send({ t: "replay", epoch: EPOCH, changes: [entry(1, "a"), entry(2, "b")] });
    first?.send({ t: "caughtUp", cursor: { epoch: EPOCH, seq: 2 } });
    first?.send({ t: "live", epoch: EPOCH, from: 4, head: 5, changes: [entry(5, "e")] });
    first?.send({ t: "live", epoch: EPOCH, from: 5, head: 6, changes: [entry(6, "f")] });
    await b.clock.advance(0);
    expect(opens).toHaveLength(2);
    expect(opens[1]?.from).toEqual({ epoch: EPOCH, seq: 2 });
    expect(first?.closed).toBe(true);
    first?.send({ t: "live", epoch: EPOCH, from: 2, head: 3, changes: [entry(3, "stale")] });
    await b.clock.advance(0);
    expect(b.changes.map((c) => (c.kind === "entry" ? c.entry.seq : c.seq))).toEqual([1, 2]);
  });

  it("awaits onReset before it delivers what follows", async () => {
    const { transport, opens } = scripted();
    const b = base(transport, { epoch: "old", seq: 3 });
    const gate = Promise.withResolvers<void>();
    follow({ ...b.options, onReset: () => gate.promise });
    const c = opens[0];
    c?.send({ t: "hello", wire: 1 });
    c?.send({ t: "reset", reason: "epoch", cursor: { epoch: EPOCH, seq: 1 }, replay: "full" });
    c?.send({ t: "replay", epoch: EPOCH, changes: [entry(1, "a")] });
    c?.send({ t: "caughtUp", cursor: { epoch: EPOCH, seq: 1 } });
    await b.clock.advance(0);
    expect(b.changes).toEqual([]);
    gate.resolve();
    await b.clock.advance(0);
    expect(b.changes).toEqual([entry(1, "a")]);
    expect(b.phases.at(-1)).toBe("live");
  });

  it("keeps asking for 'head' until it holds a cursor", async () => {
    const { transport, opens } = scripted();
    const b = base(transport, "head");
    follow(b.options);
    opens[0]?.send({ t: "hello", wire: 1 });
    opens[0]?.end();
    await b.clock.advance(100);
    expect(opens[1]?.from).toBe("head");
    opens[1]?.send({ t: "hello", wire: 1 });
    opens[1]?.send({ t: "caughtUp", cursor: { epoch: EPOCH, seq: 7 } });
    await b.clock.advance(0);
    opens[1]?.end();
    // A drop after live waits one first-attempt delay (baseMs 100, no jitter).
    await b.clock.advance(100);
    expect(opens[2]?.from).toEqual({ epoch: EPOCH, seq: 7 });
  });

  it.each([
    ["unauthorized", true],
    ["forbidden", true],
    ["gone", true],
    ["bad_cursor", true],
    ["bad_scope", true],
    ["revoked", true],
    ["wire_unsupported", true],
    ["unavailable", false],
  ] as const)("on closed %s ends for good: %s", async (reason, final) => {
    const { transport, opens } = scripted();
    const b = base(transport);
    follow(b.options);
    opens[0]?.send({ t: "hello", wire: 1 });
    opens[0]?.send({ t: "closed", reason });
    await b.clock.advance(1_000);
    expect(b.closed).toEqual(final ? [reason] : []);
    expect(opens.length > 1).toBe(!final);
  });

  it("ends the follower when a consumer callback throws, closing its connection", async () => {
    const { transport, opens } = scripted();
    const b = base(transport);
    follow({
      ...b.options,
      onChanges: () => {
        throw new Error("consumer bug");
      },
    });
    opens[0]?.send({ t: "hello", wire: 1 });
    opens[0]?.send({ t: "replay", epoch: EPOCH, changes: [entry(1, "a")] });
    await b.clock.advance(1_000);
    expect(opens[0]?.closed).toBe(true);
    expect(opens).toHaveLength(1);
    expect(b.closed).toEqual(["unavailable"]);
  });
});

describe("follow, reconnect pacing", () => {
  it("waits a backoff delay before reconnecting to a server that closes right after caughtUp", async () => {
    const { transport, opens } = scripted();
    const b = base(transport);
    const serving: LogTransport = {
      open(scope, from) {
        const conn = transport.open(scope, from);
        const s = opens.at(-1);
        // Bounded, so a regression fails instead of spinning forever.
        if (opens.length <= 20)
          queueMicrotask(() => {
            s?.send({ t: "hello", wire: 1 });
            s?.send({ t: "caughtUp", cursor: { epoch: EPOCH, seq: 0 } });
            s?.send({ t: "closed", reason: "unavailable" });
          });
        return conn;
      },
    };
    follow({ ...b.options, transport: serving });
    for (let i = 0; i < 5; i++) await b.clock.advance(0);
    expect(opens).toHaveLength(1);
    expect(b.phases.at(-1)).toBe("backing_off");
    await b.clock.advance(100);
    expect(opens).toHaveLength(2);
    expect(b.closed).toEqual([]);
  });

  it("resubscribes after a gap at once, but not twice in a row", async () => {
    const { transport, opens } = scripted();
    const b = base(transport);
    follow(b.options);
    const gapAfterLive = (i: number) => {
      opens[i]?.send({ t: "hello", wire: 1 });
      opens[i]?.send({ t: "caughtUp", cursor: { epoch: EPOCH, seq: 2 } });
      opens[i]?.send({ t: "live", epoch: EPOCH, from: 4, head: 5, changes: [entry(5, "e")] });
    };
    gapAfterLive(0);
    await b.clock.advance(0);
    expect(opens).toHaveLength(2);
    gapAfterLive(1);
    await b.clock.advance(0);
    expect(opens).toHaveLength(2);
    await b.clock.advance(100);
    expect(opens).toHaveLength(3);
  });

  it("starts a fresh count once a connection reached live", async () => {
    const { transport, opens } = scripted();
    const b = base(transport);
    follow({ ...b.options, backoff: { baseMs: 100, maxMs: 100, jitter: "none", maxAttempts: 2 } });
    const live = (i: number) => {
      opens[i]?.send({ t: "hello", wire: 1 });
      opens[i]?.send({ t: "caughtUp", cursor: { epoch: EPOCH, seq: 0 } });
    };
    opens[0]?.end();
    await b.clock.advance(100);
    live(1);
    await b.clock.advance(0);
    opens[1]?.end();
    await b.clock.advance(100);
    opens[2]?.end();
    await b.clock.advance(100);
    live(3);
    await b.clock.advance(0);
    expect(opens).toHaveLength(4);
    expect(b.closed).toEqual([]);
    expect(b.phases.at(-1)).toBe("live");
  });

  it("counts an open that throws as a drop and reconnects under backoff", async () => {
    const { transport, opens } = scripted();
    const b = base(transport);
    let first = true;
    const flaky: LogTransport = {
      open(scope, from) {
        if (first) {
          first = false;
          throw new TypeError("Invalid URL");
        }
        return transport.open(scope, from);
      },
    };
    follow({ ...b.options, transport: flaky });
    await b.clock.advance(0);
    expect(b.phases).toContain("backing_off");
    await b.clock.advance(100);
    expect(opens).toHaveLength(1);
    expect(b.closed).toEqual([]);
  });

  it.each([
    [0, false],
    [1, false],
    [2, true],
  ])("on hello naming wire %i ends as wire_unsupported: %s", async (wire, ends) => {
    const { transport, opens } = scripted();
    const b = base(transport);
    follow(b.options);
    opens[0]?.send({ t: "hello", wire });
    opens[0]?.send({ t: "caughtUp", cursor: { epoch: EPOCH, seq: 0 } });
    await b.clock.advance(0);
    expect(b.closed).toEqual(ends ? ["wire_unsupported"] : []);
    expect(b.phases.at(-1)).toBe(ends ? "closed" : "live");
  });

  it("delivers ephemerals only while live, and hands onCaughtUp the cursor", async () => {
    const { transport, opens } = scripted();
    const b = base(transport);
    const ephemerals: unknown[] = [];
    const caught: Cursor[] = [];
    follow({
      ...b.options,
      onEphemeral: (e) => void ephemerals.push(Reflect.get(e, "text")),
      onCaughtUp: (c) => void caught.push(c),
    });
    opens[0]?.send({ t: "hello", wire: 1 });
    opens[0]?.send({ t: "ephemeral", body: note("early") });
    opens[0]?.send({ t: "caughtUp", cursor: { epoch: EPOCH, seq: 3 } });
    opens[0]?.send({ t: "ephemeral", body: note("typing") });
    await b.clock.advance(0);
    expect(ephemerals).toEqual(["typing"]);
    expect(caught).toEqual([{ epoch: EPOCH, seq: 3 }]);
  });
});

/** The text a consumer assembles for one key: an entry's full value, then each delta's suffix. */
function textOf(changes: readonly Change[]): string {
  let text = "";
  for (const c of changes) {
    const t = String(Reflect.get(c.kind === "entry" ? c.entry.body : c.body, "text"));
    text = c.kind === "entry" ? t : text + t;
  }
  return text;
}

describe("follow over real transports", () => {
  it("extend text survives a reconnect mid-stream with no doubled text, also as createLogFeed rows", async () => {
    const s = await setup();
    const rig = sseRig(s.log, s.serve);
    const extend = (text: string) =>
      s.log.write("s", [{ op: "extend", key: "k", field: "text", body: note(text) }]);
    const changes: Change[] = [];
    const f = follow({
      transport: rig.transport,
      scope: "s",
      from: null,
      backoff: { baseMs: 50, maxMs: 50, jitter: "none" },
      clock: s.clock,
      random: seededRandom(1),
      onChanges: (c) => void changes.push(...c),
      onReset: () => {},
    });
    const rows: LogRow<TypedBody>[] = [];
    const feed = createLogFeed<TypedBody>({
      transport: rig.transport,
      scope: "s",
      from: null,
      backoff: { baseMs: 50, maxMs: 50, jitter: "none" },
      clock: s.clock,
      random: seededRandom(2),
    });
    const cancel = feed.subscribe({
      onRows: (r) => void rows.push(...r),
      onReset: () => {},
      onPhase: () => {},
    });
    await extend("Hel");
    await s.until(() => f.phase === "live", "live");
    await extend("lo");
    await s.until(() => changes.length === 2 && rows.length === 2, "the delta");
    rig.dropAll();
    await extend(" world");
    await s.clock.advance(50);
    await s.until(
      () => f.phase === "live" && textOf(changes) === "Hello world",
      "the rest after the reconnect",
    );
    await s.settle(3);
    expect(rig.conns).toHaveLength(4);
    expect(rig.conns.slice(0, 2).every((c) => c.closed)).toBe(true);
    // After the reconnect the replay restates the key in full; step() hands on only the unseen suffix.
    expect(rig.conns[2]?.messages.some((m) => m.t === "replay")).toBe(true);
    expect(changes.map((c) => c.kind)).toEqual(["entry", "delta", "delta"]);
    expect(textOf(changes)).toBe("Hello world");
    expect(rows.map((r) => Reflect.get(r.body, "text")).join("")).toBe("Hello world");
    f.close();
    cancel();
  });

  it("multiplexes two scopes on one WebSocket", async () => {
    const s = await setup();
    const rig = await wsRig(s.log, s.serve);
    const got: Record<string, string[]> = { a: [], b: [] };
    for (const scope of ["a", "b"])
      follow({
        transport: rig.transport,
        scope,
        from: null,
        backoff: { baseMs: 50, maxMs: 50, jitter: "none" },
        clock: s.clock,
        random: seededRandom(1),
        onChanges: (c) => {
          for (const x of c)
            if (x.kind === "entry") got[scope]?.push(String(Reflect.get(x.entry.body, "text")));
        },
        onReset: () => {},
      });
    await s.log.write("a", [{ op: "append", body: note("a1") }]);
    await s.log.write("b", [{ op: "append", body: note("b1") }]);
    await s.until(() => got["a"]?.length === 1 && got["b"]?.length === 1, "both scopes");
    const subscribes = rig.sent().filter((f) => Reflect.get(Object(f), "t") === "subscribe");
    expect(subscribes.map((f) => Reflect.get(Object(f), "scope"))).toEqual(["a", "b"]);
    expect(got).toEqual({ a: ["a1"], b: ["b1"] });
  });
});

/** A row as its seq and text. */
const text = (r: LogRow<TypedBody>) => [r.seq, Reflect.get(r.body, "text")];

/** A createLogFeed over a scripted transport, recording its final close. */
function feedOf(transport: LogTransport) {
  const clock = fakeClock();
  const closed: string[] = [];
  const feed = createLogFeed<TypedBody>({
    transport,
    scope: "s",
    from: null,
    backoff: { baseMs: 10, maxMs: 10, jitter: "none" },
    clock,
    random: seededRandom(1),
    onClosed: (r) => void closed.push(r),
  });
  return { clock, closed, feed };
}

/** A feed subscriber that records its phases and row seqs. */
function watcher() {
  const phases: string[] = [];
  const rows: unknown[] = [];
  return {
    phases,
    rows,
    handlers: {
      onRows: (r: readonly LogRow<TypedBody>[]) => void rows.push(...r.map((x) => x.seq)),
      onReset: () => {},
      onPhase: (p: string) => void phases.push(p),
    },
  };
}

describe("createLogFeed", () => {
  it("gives a late subscriber the rows delivered before it joined, so it can rebuild what it missed", async () => {
    const s = await setup();
    const rig = sseRig(s.log, s.serve);
    const feed = createLogFeed<TypedBody>({
      transport: rig.transport,
      scope: "s",
      from: null,
      backoff: { baseMs: 50, maxMs: 50, jitter: "none" },
      clock: s.clock,
      random: seededRandom(1),
    });
    const first: LogRow<TypedBody>[] = [];
    const late: LogRow<TypedBody>[] = [];
    let phase = "";
    const cancelFirst = feed.subscribe({
      onRows: (r) => void first.push(...r),
      onReset: () => {},
      onPhase: (p) => {
        phase = p;
      },
    });
    await s.until(() => phase === "live", "live");
    await s.log.write("s", [{ op: "upsert", key: "reply-1", body: note("He") }]);
    for (const t of ["llo", " world"]) {
      await s.log.write("s", [{ op: "extend", key: "reply-1", field: "text", body: note(t) }]);
      await s.until(() => first.at(-1)?.seq === (t === "llo" ? 2 : 3), t);
    }
    const latePhases: string[] = [];
    const cancelLate = feed.subscribe({
      onRows: (r) => void late.push(...r),
      onReset: () => {},
      onPhase: (p) => void latePhases.push(p),
    });
    expect(latePhases).toEqual(["live"]);
    expect(late.map(text)).toEqual(first.map(text));
    await s.log.write("s", [{ op: "extend", key: "reply-1", field: "text", body: note("!") }]);
    await s.until(() => late.at(-1)?.seq === 4 && first.at(-1)?.seq === 4, "the last delta");
    expect(late.map(text)).toEqual(first.map(text));
    expect(late.map((r) => r.seq)).toEqual([1, 2, 3, 4]);
    // The rows say which is a whole value and which a suffix, so replacing and appending gives the stored text.
    expect(late.map((r) => [r.kind, r.key])).toEqual([
      ["entry", "reply-1"],
      ["entry", "reply-1"],
      ["delta", "reply-1"],
      ["delta", "reply-1"],
    ]);
    let held = "";
    for (const r of late) {
      const t = String(Reflect.get(r.body, "text"));
      held = r.kind === "delta" ? held + t : t;
    }
    expect(held).toBe("Hello world!");
    cancelFirst();
    cancelLate();
  });

  it("starts over for everyone when a late subscriber joins past maxHeldRows", async () => {
    const { transport, opens } = scripted();
    const clock = fakeClock();
    const feed = createLogFeed<TypedBody>({
      transport,
      scope: "s",
      from: null,
      backoff: { baseMs: 10, maxMs: 10, jitter: "none" },
      clock,
      random: seededRandom(1),
      maxHeldRows: 1,
    });
    let resets = 0;
    const a = watcher();
    feed.subscribe({ ...a.handlers, onReset: () => void (resets += 1) });
    opens[0]?.send({ t: "hello", wire: 1 });
    opens[0]?.send({ t: "replay", epoch: EPOCH, changes: [entry(1, "a"), entry(2, "b")] });
    opens[0]?.send({ t: "caughtUp", cursor: { epoch: EPOCH, seq: 2 } });
    await clock.advance(0);
    const late = watcher();
    feed.subscribe(late.handlers);
    expect(opens).toHaveLength(2);
    expect(opens[0]?.closed).toBe(true);
    expect(opens[1]?.from).toBeNull();
    expect(resets).toBe(1);
    opens[1]?.send({ t: "hello", wire: 1 });
    opens[1]?.send({ t: "replay", epoch: EPOCH, changes: [entry(1, "a"), entry(2, "b")] });
    opens[1]?.send({ t: "caughtUp", cursor: { epoch: EPOCH, seq: 2 } });
    await clock.advance(0);
    expect(a.rows).toEqual([1, 2, 1, 2]);
    expect(late.rows).toEqual([1, 2]);
    expect(late.phases.at(-1)).toBe("live");
  });

  it("resets the subscribers still there before a new follower replays to them", async () => {
    const { transport, opens } = scripted();
    const { clock, feed } = feedOf(transport);
    let resets = 0;
    const a = watcher();
    feed.subscribe({ ...a.handlers, onReset: () => void (resets += 1) });
    opens[0]?.send({ t: "hello", wire: 1 });
    opens[0]?.send({ t: "replay", epoch: EPOCH, changes: [entry(1, "a")] });
    opens[0]?.send({ t: "caughtUp", cursor: { epoch: EPOCH, seq: 1 } });
    opens[0]?.send({ t: "closed", reason: "revoked" });
    await clock.advance(0);
    const b = watcher();
    feed.subscribe(b.handlers);
    expect(resets).toBe(1);
    expect(b.rows).toEqual([]);
  });

  it("tells its subscribers what a server reset's replay restates", async () => {
    const { transport, opens } = scripted();
    const { clock, feed } = feedOf(transport);
    const resets: unknown[] = [];
    feed.subscribe({ ...watcher().handlers, onReset: (r) => void resets.push(r) });
    opens[0]?.send({ t: "hello", wire: 1 });
    opens[0]?.send({ t: "caughtUp", cursor: { epoch: EPOCH, seq: 1 } });
    opens[0]?.send({
      t: "reset",
      reason: "behind",
      cursor: { epoch: EPOCH, seq: 40 },
      replay: "none",
    });
    await clock.advance(0);
    expect(resets).toEqual([{ replay: "none" }]);
  });

  it("refuses a maxHeldRows that is not a whole number from 0", () => {
    const { transport } = scripted();
    for (const maxHeldRows of [-1, 1.5, Number.NaN])
      expect(() =>
        createLogFeed<TypedBody>({
          transport,
          scope: "s",
          from: null,
          backoff: { baseMs: 10, maxMs: 10, jitter: "none" },
          clock: fakeClock(),
          random: seededRandom(1),
          maxHeldRows,
        }),
      ).toThrow(/maxHeldRows/);
  });

  it("follows while it has subscribers and starts again for the next first one", async () => {
    const { transport, opens } = scripted();
    const clock = fakeClock();
    const feed = createLogFeed<TypedBody>({
      transport,
      scope: "s",
      from: null,
      backoff: { baseMs: 10, maxMs: 10, jitter: "none" },
      clock,
      random: seededRandom(1),
    });
    const quiet = { onRows: () => {}, onReset: () => {}, onPhase: () => {} };
    const a = feed.subscribe(quiet);
    const b = feed.subscribe(quiet);
    expect(opens).toHaveLength(1);
    a();
    expect(opens[0]?.closed).toBe(false);
    b();
    expect(opens[0]?.closed).toBe(true);
    feed.subscribe(quiet);
    expect(opens).toHaveLength(2);
    expect(opens[1]?.from).toBeNull();
  });

  it("gives a late subscriber the current phase, and reads offline while backing off", async () => {
    const { transport, opens } = scripted();
    const { clock, feed } = feedOf(transport);
    const a = watcher();
    feed.subscribe(a.handlers);
    opens[0]?.send({ t: "hello", wire: 1 });
    opens[0]?.send({ t: "caughtUp", cursor: { epoch: EPOCH, seq: 0 } });
    await clock.advance(0);
    const late = watcher();
    feed.subscribe(late.handlers);
    expect(late.phases).toEqual(["live"]);
    opens[0]?.end();
    await clock.advance(0);
    expect(a.phases.at(-1)).toBe("offline");
    expect(late.phases.at(-1)).toBe("offline");
  });

  it("keeps the other subscribers going when one handler throws", async () => {
    const { transport, opens } = scripted();
    const { clock, feed } = feedOf(transport);
    feed.subscribe({
      onRows: () => {
        throw new Error("one subscriber's bug");
      },
      onReset: () => {},
      onPhase: () => {},
    });
    const b = watcher();
    feed.subscribe(b.handlers);
    opens[0]?.send({ t: "hello", wire: 1 });
    opens[0]?.send({ t: "replay", epoch: EPOCH, changes: [entry(1, "a")] });
    opens[0]?.send({ t: "caughtUp", cursor: { epoch: EPOCH, seq: 1 } });
    opens[0]?.send({ t: "live", epoch: EPOCH, from: 1, head: 2, changes: [entry(2, "b")] });
    await clock.advance(0);
    expect(b.rows).toEqual([1, 2]);
    expect(b.phases.at(-1)).toBe("live");
    expect(opens).toHaveLength(1);
    expect(opens[0]?.closed).toBe(false);
  });

  it("starts a new follower on the next subscribe once the last one ended for good", async () => {
    const { transport, opens } = scripted();
    const { clock, closed, feed } = feedOf(transport);
    const a = watcher();
    feed.subscribe(a.handlers);
    opens[0]?.send({ t: "hello", wire: 1 });
    opens[0]?.send({ t: "closed", reason: "forbidden" });
    await clock.advance(0);
    expect(closed).toEqual(["forbidden"]);
    expect(a.phases.at(-1)).toBe("offline");
    feed.subscribe(watcher().handlers);
    expect(opens).toHaveLength(2);
  });
});

const c = (epoch: string, seq: number): Cursor => ({ epoch, seq });

describe("minCursor", () => {
  it.each([
    [[], null],
    [[c("aa", 4)], c("aa", 4)],
    [[c("aa", 4), c("aa", 2), c("aa", 9)], c("aa", 2)],
    [[c("aa", 4), c("bb", 2)], null],
  ])("minCursor(%j) is %j", (heads, expected) => {
    expect(minCursor(heads)).toEqual(expected);
  });
});
