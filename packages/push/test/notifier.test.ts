import { fakeClock } from "@keel-kit/base/testing/clock";
import { memoryLogger } from "@keel-kit/log/testing/logger";
import { InvariantError } from "@keel-kit/result/invariant";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Presence, PushPayload } from "../src/index.ts";
import {
  createDigest,
  createNotifier,
  DEFAULT_PRESENCE_TIMEOUT_MS,
  DEFAULT_STORE_TIMEOUT_MS,
  memoryPresence,
  type PushTransport,
  type SendResult,
} from "../src/server.ts";
import { fakePushTransport, type ScriptedAnswer } from "../src/testing/push-transport.ts";
import { memorySubscriptionStore } from "../src/testing/subscription-store.ts";
import { examplePayload, exampleSubscription } from "../src/testing.ts";

async function setup(answers: ScriptedAnswer[], presence?: Presence) {
  const clock = fakeClock({ now: 5_000 });
  const store = memorySubscriptionStore();
  const transport = fakePushTransport(answers);
  const logger = memoryLogger();
  for (const [i] of answers.entries())
    await store.upsert("owner-a", `dev-${i}`, exampleSubscription(i));
  const notifier = createNotifier({
    transport,
    store,
    clock,
    logger,
    ...(presence === undefined ? {} : { presence }),
  });
  return { store, transport, logger, notifier, clock };
}

describe("createNotifier", () => {
  it("counts each device's outcome, notes every one and then removes a gone subscription", async () => {
    const { store, notifier } = await setup([201, 410, 404, 429, "network", 400]);
    expect(await notifier.send("owner-a", examplePayload())).toEqual({
      devices: 6,
      delivered: 1,
      gone: 2,
      failed: 3,
      retryable: 2,
      skipped: false,
      storeFailed: false,
    });
    expect((await store.list("owner-a")).map((d) => d.deviceId)).toEqual([
      "dev-0",
      "dev-3",
      "dev-4",
      "dev-5",
    ]);
    expect(store.noted.map((n) => [n.deviceId, n.at])).toEqual(
      ["dev-0", "dev-1", "dev-2", "dev-3", "dev-4", "dev-5"].map((d) => [d, 5_000]),
    );
  });

  it("removes a stored subscription the transport refuses to send to", async () => {
    const { store, notifier, transport } = await setup([]);
    await store.upsert("owner-a", "dev-bad", {
      ...exampleSubscription(9),
      endpoint: "https://push.example.com/send/canary",
    });
    expect(await notifier.send("owner-a", examplePayload())).toMatchObject({ gone: 1, failed: 0 });
    expect(await store.list("owner-a")).toEqual([]);
    expect(transport.sends).toHaveLength(0);
  });

  it("sends to every device at once, not one after another", async () => {
    const started: (() => void)[] = [];
    const transport: PushTransport = {
      send: () =>
        new Promise<SendResult>((resolve) => {
          started.push(() => resolve({ ok: true, value: "sent" }));
        }),
    };
    const store = memorySubscriptionStore();
    for (const i of [0, 1, 2]) await store.upsert("owner-a", `dev-${i}`, exampleSubscription(i));
    const sending = createNotifier({ transport, store, clock: fakeClock() }).send(
      "owner-a",
      examplePayload(),
    );
    await vi.waitFor(() => expect(started).toHaveLength(3));
    for (const go of started) go();
    expect((await sending).delivered).toBe(3);
  });

  it("skips an owner with a visible tab unless told to send anyway", async () => {
    const clock = fakeClock();
    const presence = memoryPresence({ clock });
    await presence.report("owner-a", "tab-1", true);
    const { notifier, transport } = await setup([201], presence);
    expect(await notifier.send("owner-a", examplePayload())).toEqual({
      devices: 0,
      delivered: 0,
      gone: 0,
      failed: 0,
      retryable: 0,
      skipped: true,
      storeFailed: false,
    });
    expect(transport.sends).toHaveLength(0);
    expect(
      (await notifier.send("owner-a", examplePayload(), { evenIfVisible: true })).delivered,
    ).toBe(1);
  });

  it("sends when presence fails", async () => {
    const broken: Presence = {
      report: () => Promise.resolve(),
      visible: () => Promise.reject(new Error("down")),
    };
    const { notifier, logger } = await setup([201], broken);
    expect((await notifier.send("owner-a", examplePayload())).delivered).toBe(1);
    expect(logger.lines.map((l) => l.event)).toContain("push.presence_failed");
  });

  it("sends when presence does not answer within presenceTimeoutMs, and not before", async () => {
    const stalled: Presence = {
      report: () => Promise.resolve(),
      visible: () => new Promise<boolean>(() => {}),
    };
    const { notifier, logger, clock, transport } = await setup([201], stalled);
    let outcome: unknown;
    const sending = notifier.send("owner-a", examplePayload()).then((o) => {
      outcome = o;
    });
    await clock.advance(DEFAULT_PRESENCE_TIMEOUT_MS - 1);
    expect(transport.sends).toHaveLength(0);
    await clock.advance(1);
    await sending;
    expect(outcome).toMatchObject({ delivered: 1, skipped: false });
    expect(logger.lines.find((l) => l.event === "push.presence_failed")).toMatchObject({
      reason: "timeout",
    });
  });

  it("refuses a presenceTimeoutMs that is not positive and finite", () => {
    const store = memorySubscriptionStore();
    for (const presenceTimeoutMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY])
      expect(() =>
        createNotifier({ transport: fakePushTransport(), store, presenceTimeoutMs }),
      ).toThrow(InvariantError);
  });

  it("ends with storeFailed, not a hang, when store.list does not answer within storeTimeoutMs", async () => {
    const { store, notifier, transport, logger, clock } = await setup([201]);
    store.list = () => new Promise(() => {});
    let outcome: unknown;
    const sending = notifier.send("owner-a", examplePayload()).then((o) => {
      outcome = o;
    });
    await clock.advance(DEFAULT_STORE_TIMEOUT_MS - 1);
    expect(outcome).toBeUndefined();
    await clock.advance(1);
    await sending;
    expect(outcome).toMatchObject({ devices: 0, delivered: 0, failed: 0, storeFailed: true });
    expect(transport.sends).toHaveLength(0);
    expect(logger.lines.find((l) => l.event === "push.store_failed")).toMatchObject({
      op: "list",
      reason: "timeout",
    });
  });

  it("ends with storeFailed instead of rejecting when store.list fails", async () => {
    const { store, notifier, logger } = await setup([201]);
    store.list = () => Promise.reject(new Error("db down"));
    expect(await notifier.send("owner-a", examplePayload())).toMatchObject({ storeFailed: true });
    expect(logger.lines.find((l) => l.event === "push.store_failed")).toMatchObject({
      reason: "error",
    });
  });

  it("bounds noteResult and remove too, and still counts the send", async () => {
    const { store, notifier, logger, clock } = await setup([410]);
    store.noteResult = () => new Promise(() => {});
    store.remove = () => new Promise(() => {});
    const sending = notifier.send("owner-a", examplePayload());
    await clock.advance(2 * DEFAULT_STORE_TIMEOUT_MS);
    expect(await sending).toMatchObject({ devices: 1, gone: 1, storeFailed: false });
    const events = logger.lines.map((l) => l.event);
    expect(events).toContain("push.note_failed");
    expect(events).toContain("push.remove_failed");
  });

  it("refuses a storeTimeoutMs that is not positive and finite", () => {
    const store = memorySubscriptionStore();
    for (const storeTimeoutMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY])
      expect(() =>
        createNotifier({ transport: fakePushTransport(), store, storeTimeoutMs }),
      ).toThrow(InvariantError);
  });

  it("carries the longest Retry-After among the retryable failures", async () => {
    const { notifier } = await setup([
      { status: 429, retryAfter: "30" },
      { status: 503, retryAfter: "90" },
      201,
    ]);
    expect(await notifier.send("owner-a", examplePayload())).toMatchObject({
      delivered: 1,
      retryable: 2,
      retryAfterMs: 90_000,
    });
  });

  it("logs a failure's error code and Retry-After, and counts a refused certificate as permanent", async () => {
    const { notifier, logger } = await setup([
      "certificate",
      "network",
      { status: 429, retryAfter: "5" },
    ]);
    expect(await notifier.send("owner-a", examplePayload())).toMatchObject({
      failed: 3,
      retryable: 2,
    });
    const failed = logger.lines.filter((l) => l.event === "push.send_failed");
    expect(failed).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "certificate", code: "DEPTH_ZERO_SELF_SIGNED_CERT" }),
        expect.objectContaining({ kind: "network", code: "ECONNRESET" }),
        expect.objectContaining({ kind: "rejected", status: 429, retryAfterMs: 5_000 }),
      ]),
    );
  });

  it("passes the send options through to the transport", async () => {
    const { notifier, transport } = await setup([201]);
    await notifier.send("owner-a", examplePayload(), { ttlS: 60, urgency: "high", topic: "chat" });
    expect(transport.sends[0]?.options).toEqual({ ttlS: 60, urgency: "high", topic: "chat" });
  });

  it("logs the push service's host, never the endpoint path or the payload", async () => {
    const { notifier, logger } = await setup([410, 500]);
    await notifier.send("owner-a", { ...examplePayload(), body: "private words" });
    const text = JSON.stringify(logger.lines);
    expect(text).toContain("fcm.googleapis.com");
    expect(text).not.toContain("/fcm/send");
    expect(text).not.toContain("private words");
  });
});

describe("memoryPresence", () => {
  it("keeps at most maxTabsPerOwner tabs, evicting the one heard from longest ago", async () => {
    const clock = fakeClock();
    const presence = memoryPresence({ clock, maxTabsPerOwner: 2 });
    await presence.report("owner-a", "tab-1", true);
    await clock.advance(1);
    await presence.report("owner-a", "tab-2", true);
    await presence.report("owner-a", "tab-3", true);
    await presence.report("owner-a", "tab-2", false);
    await presence.report("owner-a", "tab-3", false);
    expect(await presence.visible("owner-a")).toBe(false);
  });

  it.each([[{ windowMs: 0 }], [{ maxTabsPerOwner: 0 }]])("refuses %j", (o) => {
    expect(() => memoryPresence({ clock: fakeClock(), ...o })).toThrow();
  });
});

interface Msg {
  id: string;
  chat?: string;
  text: string;
}

function digestSetup(o?: {
  failGroup?: string;
  renderFails?: string;
  gate?: Promise<void>;
  bug?: boolean;
}) {
  const clock = fakeClock();
  const delivered: PushPayload[] = [];
  const logger = memoryLogger();
  const digest = createDigest<Msg>({
    windowMs: 2_000,
    clock,
    logger,
    dedupeKey: (m) => m.id,
    groupKey: (m) => {
      if (m.text === "bad") throw new Error("no group");
      return m.chat;
    },
    render: (g) => {
      if (o?.bug === true) throw new InvariantError("render bug");
      if (g[0]?.chat !== undefined && g[0].chat === o?.renderFails) throw new Error("no copy");
      return {
        ...examplePayload(),
        tag: g[0]?.chat ?? "solo",
        body: g.map((m) => m.text).join("|"),
      };
    },
    async deliver(p) {
      await o?.gate;
      if (p.tag === o?.failGroup) throw new Error("down");
      delivered.push(p);
    },
  });
  return { clock, delivered, digest, logger };
}

describe("createDigest", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("sends one payload per group when the window ends, deduping by key with the latest message", async () => {
    const { clock, delivered, digest } = digestSetup();
    digest.add({ id: "1", chat: "a", text: "one" });
    digest.add({ id: "2", chat: "b", text: "two" });
    digest.add({ id: "3", chat: "a", text: "three" });
    digest.add({ id: "1", chat: "a", text: "one again" });
    await clock.advance(1_999);
    expect(delivered).toHaveLength(0);
    await clock.advance(1);
    expect(delivered.map((p) => [p.tag, p.body])).toEqual([
      ["a", "one again|three"],
      ["b", "two"],
    ]);
  });

  it("sends a message without a group alone, never merged", async () => {
    const { delivered, digest } = digestSetup();
    digest.add({ id: "1", text: "x" });
    digest.add({ id: "2", text: "y" });
    await digest.flush();
    expect(delivered.map((p) => p.body)).toEqual(["x", "y"]);
  });

  it("flush sends at once, cancels the window and is idempotent", async () => {
    const { clock, delivered, digest } = digestSetup();
    digest.add({ id: "1", chat: "a", text: "x" });
    await digest.flush();
    await digest.flush();
    expect(clock.pending()).toBe(0);
    expect(delivered).toHaveLength(1);
  });

  it("measures the window from the first pending message, not the latest", async () => {
    const { clock, delivered, digest } = digestSetup();
    digest.add({ id: "1", chat: "a", text: "one" });
    await clock.advance(1_500);
    digest.add({ id: "2", chat: "a", text: "two" });
    await clock.advance(499);
    expect(delivered).toHaveLength(0);
    await clock.advance(1);
    expect(delivered.map((p) => p.body)).toEqual(["one|two"]);
  });

  it("a failed render loses no other group and flush does not reject", async () => {
    const { delivered, digest, logger } = digestSetup({ renderFails: "a" });
    digest.add({ id: "1", chat: "a", text: "x" });
    digest.add({ id: "2", chat: "b", text: "y" });
    await expect(digest.flush()).resolves.toBeUndefined();
    expect(delivered.map((p) => p.tag)).toEqual(["b"]);
    const events = logger.lines.map((l) => l.event);
    expect(events).toContain("push.digest_render_failed");
    expect(events).not.toContain("push.digest_deliver_failed");
    expect(logger.lines.find((l) => l.event === "push.digest_render_failed")).toMatchObject({
      group: "a",
      size: 1,
    });
  });

  it("hands deliver the group's key and messages with the payload", async () => {
    const groups: unknown[] = [];
    const digest = createDigest<Msg>({
      windowMs: 1_000,
      clock: fakeClock(),
      dedupeKey: (m) => m.id,
      groupKey: (m) => m.chat,
      render: () => examplePayload(),
      async deliver(_p, g) {
        groups.push(g);
      },
    });
    digest.add({ id: "1", chat: "owner-a:chat-1", text: "x" });
    digest.add({ id: "2", text: "y" });
    await digest.flush();
    expect(groups).toEqual([
      { key: "owner-a:chat-1", messages: [{ id: "1", chat: "owner-a:chat-1", text: "x" }] },
      { key: undefined, messages: [{ id: "2", text: "y" }] },
    ]);
  });

  it("a groupKey that throws reaches add's caller and loses nothing queued", async () => {
    const { delivered, digest } = digestSetup();
    digest.add({ id: "1", chat: "a", text: "x" });
    expect(() => digest.add({ id: "2", chat: "a", text: "bad" })).toThrow("no group");
    digest.add({ id: "3", chat: "b", text: "y" });
    await digest.flush();
    expect(delivered.map((p) => p.body)).toEqual(["x", "y"]);
  });

  it("flush waits for a delivery the window already started", async () => {
    const { promise: gate, resolve: open } = Promise.withResolvers<void>();
    const { clock, delivered, digest } = digestSetup({ gate });
    digest.add({ id: "1", chat: "a", text: "x" });
    await clock.advance(2_000);
    let flushed = false;
    const flushing = digest.flush().then(() => {
      flushed = true;
    });
    await Promise.resolve();
    expect(flushed).toBe(false);
    open();
    await flushing;
    expect(delivered).toHaveLength(1);
  });

  it("rethrows a bug on the window's flush as uncaught, and rejects a manual flush with it", async () => {
    const later: (() => void)[] = [];
    vi.spyOn(globalThis, "queueMicrotask").mockImplementation((fn) => {
      later.push(fn);
    });
    const { clock, digest, logger } = digestSetup({ bug: true });
    digest.add({ id: "1", chat: "a", text: "x" });
    await clock.advance(2_000);
    await vi.waitFor(() => expect(later).toHaveLength(1));
    expect(() => later[0]?.()).toThrow("render bug");
    expect(logger.lines.map((l) => l.event)).not.toContain("push.digest_flush_failed");
    digest.add({ id: "2", chat: "a", text: "y" });
    await expect(digest.flush()).rejects.toThrow("render bug");
  });

  it("a failed delivery loses no other group", async () => {
    const { delivered, digest, logger } = digestSetup({ failGroup: "a" });
    digest.add({ id: "1", chat: "a", text: "x" });
    digest.add({ id: "2", chat: "b", text: "y" });
    await digest.flush();
    expect(delivered.map((p) => p.tag)).toEqual(["b"]);
    expect(logger.lines.find((l) => l.event === "push.digest_deliver_failed")).toMatchObject({
      group: "a",
      size: 1,
    });
  });
});
