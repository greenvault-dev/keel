import { fakeClock } from "@keel-kit/base/testing/clock";
import { seededRandom } from "@keel-kit/base/testing/random";
import { describe, expect, it } from "vitest";
import { createDurableDelivery, DEFAULT_PUSH_BACKOFF } from "../src/durable.ts";
import { createNotifier, type Notifier } from "../src/server.ts";
import { memoryPushJobStore } from "../src/testing/push-job-store.ts";
import { fakePushTransport, type ScriptedAnswer } from "../src/testing/push-transport.ts";
import { memorySubscriptionStore } from "../src/testing/subscription-store.ts";
import { examplePayload, exampleSubscription } from "../src/testing.ts";

const HOUR = 3_600_000;

const NOTHING = { devices: 0, delivered: 0, gone: 0, failed: 0, retryable: 0, storeFailed: false };

/** `answer` by send number; `devices` subscriptions, the n-th answering from `perDevice[n]` when given. */
async function setup(
  answer: ScriptedAnswer | ((n: number) => ScriptedAnswer),
  notifier?: Notifier,
  perDevice?: readonly ScriptedAnswer[],
) {
  const clock = fakeClock({ now: 10 * HOUR });
  const jobs = memoryPushJobStore({ clock });
  const store = memorySubscriptionStore();
  const devices = perDevice?.length ?? 1;
  for (let i = 1; i <= devices; i += 1)
    await store.upsert("owner-a", `dev-${i}`, exampleSubscription(i));
  let n = 0;
  const transport = fakePushTransport((to) => {
    n += 1;
    const device = Number(to.endpoint.split("-").at(-1));
    const own = perDevice?.[device - 1];
    if (own !== undefined) return own;
    return typeof answer === "function" ? answer(n) : answer;
  });
  const delivery = createDurableDelivery({
    jobs,
    notifier: notifier ?? createNotifier({ transport, store, clock }),
    clock,
    random: seededRandom(7),
    backoff: { ...DEFAULT_PUSH_BACKOFF, jitter: "none" },
  });
  await jobs.add({
    id: "job-1",
    owner: "owner-a",
    payload: examplePayload(),
    createdAt: clock.now(),
  });
  return { clock, jobs, delivery, transport };
}

describe("createDurableDelivery", () => {
  it("sends once; a second deliver of the same job is a duplicate", async () => {
    const { delivery, transport } = await setup(201);
    expect(await delivery.deliver("job-1")).toEqual({ ok: true, value: "sent" });
    expect(await delivery.deliver("job-1")).toEqual({ ok: true, value: "duplicate" });
    expect(transport.sends).toHaveLength(1);
  });

  it("has one sender under concurrent deliver", async () => {
    const { delivery, transport } = await setup(201);
    const results = await Promise.all(Array.from({ length: 6 }, () => delivery.deliver("job-1")));
    expect(results.filter((r) => r.ok && r.value === "sent")).toHaveLength(1);
    expect(results.filter((r) => r.ok && r.value === "duplicate")).toHaveLength(5);
    expect(transport.sends).toHaveLength(1);
  });

  it("backs off per the policy with a persisted nextAt, then drops after maxAttempts deliveries", async () => {
    const { clock, delivery, transport } = await setup(503);
    const outcomes: unknown[] = [];
    for (const wait of [0, 30_000, 60_000, 120_000]) {
      await clock.advance(wait);
      const r = await delivery.deliver("job-1");
      outcomes.push(
        r.ok
          ? r.value
          : r.error.kind === "retry"
            ? r.error.nextAt - clock.now()
            : r.error.kind === "dropped"
              ? r.error.reason
              : r.error.kind,
      );
    }
    expect(outcomes).toEqual([30_000, 60_000, 120_000, "max_attempts"]);
    expect(transport.sends).toHaveLength(4);
    await clock.advance(HOUR);
    expect(await delivery.deliver("job-1")).toEqual({ ok: true, value: "duplicate" });
  });

  it("does not deliver a retry before its nextAt", async () => {
    const { clock, delivery } = await setup((n) => (n === 1 ? 500 : 201));
    await delivery.deliver("job-1");
    await clock.advance(29_999);
    expect(await delivery.deliver("job-1")).toEqual({ ok: true, value: "duplicate" });
    await clock.advance(1);
    expect(await delivery.deliver("job-1")).toEqual({ ok: true, value: "sent" });
  });

  it("drops a job older than maxAge without sending", async () => {
    const { clock, delivery, transport } = await setup(201);
    await clock.advance(24 * HOUR + 1);
    const r = await delivery.deliver("job-1");
    expect(r.ok ? r.value : r.error).toMatchObject({ kind: "dropped", reason: "max_age" });
    expect(transport.sends).toHaveLength(0);
  });

  it("finishes a skipped push, and a push nobody could take as no_devices, not sent", async () => {
    const skipping: Notifier = {
      send: () => Promise.resolve({ ...NOTHING, skipped: true }),
    };
    expect(await (await setup(201, skipping)).delivery.deliver("job-1")).toEqual({
      ok: true,
      value: "skipped",
    });
    const gone = await setup(410);
    expect(await gone.delivery.deliver("job-1")).toEqual({ ok: true, value: "no_devices" });
    expect(await gone.delivery.deliver("job-1")).toEqual({ ok: true, value: "duplicate" });
    const none = await setup(201, undefined, []);
    await none.jobs.add({ id: "job-2", owner: "owner-b", payload: examplePayload(), createdAt: 0 });
    expect(await none.delivery.deliver("job-2")).toEqual({ ok: true, value: "no_devices" });
    expect(none.transport.sends).toHaveLength(0);
  });

  it("drops a push whose push service's certificate is refused, without a retry", async () => {
    const { delivery } = await setup("certificate");
    const r = await delivery.deliver("job-1");
    expect(r.ok ? r.value : r.error).toMatchObject({ kind: "dropped", reason: "refused" });
  });

  it("retries no sooner than a push service's Retry-After, and on the policy when it asks for less", async () => {
    const slow = await setup({ status: 429, retryAfter: "120" });
    const r = await slow.delivery.deliver("job-1");
    expect(r.ok ? r.value : r.error).toMatchObject({ kind: "retry", nextAt: 10 * HOUR + 120_000 });
    const quick = await setup({ status: 429, retryAfter: "1" });
    const q = await quick.delivery.deliver("job-1");
    expect(q.ok ? q.value : q.error).toMatchObject({ kind: "retry", nextAt: 10 * HOUR + 30_000 });
  });

  it("retries when the subscription store fails, though no device failed", async () => {
    const storeDown: Notifier = {
      send: () => Promise.resolve({ ...NOTHING, skipped: false, storeFailed: true }),
    };
    const r = await (await setup(201, storeDown)).delivery.deliver("job-1");
    expect(r.ok ? r.value : r.error.kind).toBe("retry");
  });

  it.each([[400], [403], [413]])(
    "drops a push every device refused for good (%i) at once, without a retry",
    async (status) => {
      const { delivery, transport } = await setup(status);
      const r = await delivery.deliver("job-1");
      expect(r.ok ? r.value : r.error).toMatchObject({ kind: "dropped", reason: "refused" });
      expect(transport.sends).toHaveLength(1);
      expect(await delivery.deliver("job-1")).toEqual({ ok: true, value: "duplicate" });
    },
  );

  it("retries while one failure is retryable, even beside a permanent one", async () => {
    const { delivery } = await setup(201, undefined, [400, 503]);
    const r = await delivery.deliver("job-1");
    expect(r.ok ? r.value : r.error.kind).toBe("retry");
  });

  it("finishes a push one device took although another failed, and sends it once", async () => {
    const { clock, delivery, transport } = await setup(201, undefined, [201, 503]);
    expect(await delivery.deliver("job-1")).toEqual({ ok: true, value: "sent" });
    expect(transport.sends).toHaveLength(2);
    await clock.advance(HOUR);
    expect(await delivery.deliver("job-1")).toEqual({ ok: true, value: "duplicate" });
    expect(transport.sends).toHaveLength(2);
  });

  it("caps the push service's TTL by what is left of maxAge, and keeps the job's options", async () => {
    const { clock, jobs, delivery, transport } = await setup(201);
    await jobs.add({
      id: "job-2",
      owner: "owner-a",
      payload: examplePayload(),
      send: { ttlS: 86_400, urgency: "high", topic: "chat" },
      createdAt: clock.now(),
    });
    await clock.advance(23 * HOUR + 500);
    await delivery.deliver("job-1");
    await delivery.deliver("job-2");
    expect(transport.sends.map((x) => x.options)).toEqual([
      { ttlS: 3_599 },
      { ttlS: 3_599, urgency: "high", topic: "chat" },
    ]);
  });

  it("a worker whose lease ran out neither reschedules nor resends a job a later claim finished", async () => {
    const { clock, jobs, transport } = await setup(201);
    const { promise: gate, resolve: release } = Promise.withResolvers<void>();
    const slow: Notifier = {
      async send() {
        await gate;
        return { ...NOTHING, failed: 1, retryable: 1, skipped: false };
      },
    };
    const opts = { jobs, clock, random: seededRandom(1), leaseS: 60 };
    const stale = createDurableDelivery({ ...opts, notifier: slow });
    const first = stale.deliver("job-1");
    await clock.advance(61_000);
    const fresh = createDurableDelivery({
      ...opts,
      notifier: createNotifier({ transport, store: memorySubscriptionStore(), clock }),
    });
    expect((await fresh.deliver("job-1")).ok).toBe(true);
    release();
    // Its retry was not persisted, so it does not claim one.
    expect(await first).toEqual({ ok: true, value: "duplicate" });
    await clock.advance(HOUR);
    expect(await fresh.deliver("job-1")).toEqual({ ok: true, value: "duplicate" });
  });

  it("names an unknown id unknown_job, not duplicate, and sends nothing", async () => {
    const { delivery, transport } = await setup(201);
    const r = await delivery.deliver("job-typo");
    expect(r.ok ? r.value : r.error.kind).toBe("unknown_job");
    expect(transport.sends).toHaveLength(0);
  });

  it("retries when the notifier throws", async () => {
    const throwing: Notifier = { send: () => Promise.reject(new Error("store down")) };
    const r = await (await setup(201, throwing)).delivery.deliver("job-1");
    expect(r.ok ? r.value : r.error.kind).toBe("retry");
  });

  it("refuses a malformed policy at construction", () => {
    const base = {
      jobs: memoryPushJobStore({ clock: fakeClock() }),
      notifier: { send: () => Promise.resolve({ ...NOTHING, skipped: false }) },
      clock: fakeClock(),
      random: seededRandom(1),
    };
    expect(() =>
      createDurableDelivery({ ...base, backoff: { ...DEFAULT_PUSH_BACKOFF, maxAttempts: 0 } }),
    ).toThrow();
    expect(() => createDurableDelivery({ ...base, leaseS: 0 })).toThrow();
  });
});
