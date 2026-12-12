// The LeaseStore contract. Every store, real or fake, passes these cases; the fake lives in
// ./testing/lease-store.
import type { Json } from "@keel-kit/base";
import {
  type Contract,
  defineContract,
  type RunOptions,
  runContract,
  type TestApi,
} from "@keel-kit/contract-kit";
import type { LeaseStore } from "./leases.ts";

/** One store under test, empty, with the app-side actions and the store's own clock. */
export interface LeaseStoreSubject {
  readonly store: LeaseStore;
  /** Queues a run and returns its id. */
  enqueue(payload: Json, tenant?: string): string | Promise<string>;
  /** Asks for a stop of a run. */
  requestStop(id: string): void | Promise<void>;
  /** The store's current time, epoch ms: the time its calls take as now. */
  now(): number;
  /**
   * Moves the store's time on by exactly ms and resolves once every later call sees it. For a store that
   * reads the database's clock, give the store under test an injectable now, such as a one-row table,
   * and update it here.
   */
  pass(ms: number): Promise<void>;
}

const LEASE = 1_000;
const REAPER = "reaper";

const idsOf = (rows: readonly { id: string }[]): string[] => rows.map((r) => r.id).toSorted();

export const leaseStoreContract: Contract<LeaseStoreSubject> = defineContract<LeaseStoreSubject>(
  "lease-store",
  [
    {
      name: "12 concurrent claimers on a barrier never share an id",
      async run(s, ctx) {
        for (let i = 0; i < 40; i += 1) await s.enqueue({ n: i });
        const barrier = Promise.withResolvers<void>();
        const claims = Array.from({ length: 12 }, async (_, i) => {
          await barrier.promise;
          return s.store.claim(`worker-${i}`, 5, LEASE);
        });
        barrier.resolve();
        const results = await Promise.all(claims);
        const ids = results.flatMap((r) => r.map((job) => job.id));
        ctx.equal(new Set(ids).size, ids.length, "no id handed out twice");
        ctx.equal(ids.length, 40, "every queued run claimed once");
        ctx.equal(
          results.every((r) => r.length <= 5),
          true,
          "no claimer got more than its limit",
        );
      },
    },
    {
      name: "a claim increments attempt and carries payload, tenant and lease",
      async run(s, ctx) {
        const id = await s.enqueue({ task: "x" }, "tenant-a");
        const before = s.now();
        const [job] = await s.store.claim("w", 1, LEASE);
        ctx.equal(job?.id, id, "the queued run");
        ctx.equal(job?.attempt, 1, "attempt");
        ctx.equal(job?.cleanupAttempts, 0, "cleanupAttempts");
        ctx.equal(job?.payload, { task: "x" }, "payload");
        ctx.equal(job?.tenant, "tenant-a", "tenant");
        ctx.equal((job?.leaseUntil ?? 0) >= before + LEASE, true, "leaseUntil");
      },
    },
    {
      name: "a claim takes at most limit and only queued runs",
      async run(s, ctx) {
        for (let i = 0; i < 3; i += 1) await s.enqueue(i);
        ctx.equal((await s.store.claim("w", 2, LEASE)).length, 2, "first claim");
        ctx.equal((await s.store.claim("w", 2, LEASE)).length, 1, "second claim");
        ctx.equal((await s.store.claim("w", 2, LEASE)).length, 0, "nothing left");
      },
    },
    {
      name: "a claim never takes a run due for cleanup",
      async run(s, ctx) {
        // Interrupted, then reaped and rescheduled due at once.
        await s.enqueue("rescheduled");
        const [r1] = await s.store.claim("w", 1, LEASE);
        const rescheduled = r1?.id ?? "missing-1";
        await s.store.settle("w", rescheduled, "interrupted");
        ctx.equal(idsOf(await s.store.reapExpired(REAPER, 10, LEASE)), [rescheduled], "reaped");
        ctx.equal(await s.store.scheduleCleanup(REAPER, rescheduled, s.now()), true, "rescheduled");
        // Interrupted, due for cleanup at once.
        await s.enqueue("interrupted");
        const [r2] = await s.store.claim("w", 1, LEASE);
        const interrupted = r2?.id ?? "missing-2";
        await s.store.settle("w", interrupted, "interrupted");
        // Its claim lapsed.
        await s.enqueue("lapsed");
        const [r3] = await s.store.claim("w", 1, LEASE);
        const lapsed = r3?.id ?? "missing-3";
        await s.pass(LEASE);
        ctx.equal(await s.store.claim("w2", 10, LEASE), [], "none of them claimed");
        ctx.equal(
          idsOf(await s.store.reapExpired("next", 10, LEASE)),
          [rescheduled, interrupted, lapsed].toSorted(),
          "all three still due for cleanup",
        );
      },
    },
    {
      name: "renew returns only rows still held and reports stopRequested",
      async run(s, ctx) {
        await s.enqueue("a");
        await s.enqueue("b");
        // The seam promises no claim order, so the later steps use the ids the claims hand out.
        const [r1] = await s.store.claim("w1", 1, LEASE);
        const [r2] = await s.store.claim("w2", 1, LEASE);
        const a = r1?.id ?? "missing-1";
        const b = r2?.id ?? "missing-2";
        ctx.equal(a === b, false, "two claims, two runs");
        const first = await s.store.renew("w1", [a, b, "no-such-id"], LEASE);
        ctx.equal([...first.keys()], [a], "only the run w1 holds");
        ctx.equal(first.get(a), { stopRequested: false }, "no stop yet");
        await s.requestStop(a);
        await s.pass(LEASE * 0.8);
        const second = await s.store.renew("w1", [a], LEASE);
        ctx.equal(second.get(a), { stopRequested: true }, "stop reported");
        await s.pass(LEASE * 0.8);
        ctx.equal([...(await s.store.renew("w1", [a], LEASE)).keys()], [a], "renew extended it");
        ctx.equal([...(await s.store.renew("w2", [b], LEASE)).keys()], [], "w2's lease lapsed");
      },
    },
    {
      name: "a renew never shortens a lease",
      async run(s, ctx) {
        const id = await s.enqueue("x");
        await s.store.claim("w", 1, LEASE);
        ctx.equal(
          [...(await s.store.renew("w", [id], LEASE / 4)).keys()],
          [id],
          "a shorter renew is answered",
        );
        await s.pass(LEASE / 2);
        ctx.equal(
          await s.store.reapExpired(REAPER, 10, LEASE),
          [],
          "the claim's lease still holds",
        );
        await s.pass(LEASE / 2);
        ctx.equal(idsOf(await s.store.reapExpired(REAPER, 10, LEASE)), [id], "lapsed at its end");
      },
    },
    {
      name: "a settle after the worker's own claim lapsed returns false and writes nothing",
      async run(s, ctx) {
        const id = await s.enqueue("x");
        await s.store.claim("w", 1, LEASE);
        await s.pass(LEASE);
        ctx.equal(await s.store.settle("w", id, "completed"), false, "lapsed, not reaped yet");
        ctx.equal(
          idsOf(await s.store.reapExpired(REAPER, 10, LEASE)),
          [id],
          "still due for cleanup",
        );
      },
    },
    {
      name: "markCleaned after the reaper's own reap lapsed returns false and writes nothing",
      async run(s, ctx) {
        const id = await s.enqueue("x");
        await s.store.claim("w", 1, LEASE);
        await s.pass(LEASE);
        ctx.equal(idsOf(await s.store.reapExpired(REAPER, 10, LEASE)), [id], "reaped");
        await s.pass(LEASE);
        ctx.equal(await s.store.markCleaned(REAPER, id), false, "lapsed, nobody reaped it since");
        const again = await s.store.reapExpired("next", 10, LEASE);
        ctx.equal(idsOf(again), [id], "not cleaned: reaped again");
        ctx.equal(again[0]?.cleanupAttempts, 0, "nothing recorded");
      },
    },
    {
      name: "scheduleCleanup after the reaper's own reap lapsed returns false and writes nothing",
      async run(s, ctx) {
        const id = await s.enqueue("x");
        await s.store.claim("w", 1, LEASE);
        await s.pass(LEASE);
        ctx.equal(idsOf(await s.store.reapExpired(REAPER, 10, LEASE)), [id], "reaped");
        await s.pass(LEASE);
        ctx.equal(
          await s.store.scheduleCleanup(REAPER, id, s.now() + LEASE * 10),
          false,
          "lapsed, nobody reaped it since",
        );
        ctx.equal(await s.store.scheduleCleanup(REAPER, id, null), false, "nor abandoned");
        const again = await s.store.reapExpired("next", 10, LEASE);
        ctx.equal(idsOf(again), [id], "due at once, not at nextAt");
        ctx.equal(again[0]?.cleanupAttempts, 0, "no failed cleanup counted");
      },
    },
    {
      name: "a lapsed lease is reaped once, and the old worker's settle returns false",
      async run(s, ctx) {
        const id = await s.enqueue("x");
        await s.store.claim("w", 1, LEASE);
        await s.pass(LEASE / 2);
        ctx.equal(await s.store.reapExpired(REAPER, 10, LEASE), [], "not before it lapses");
        await s.pass(LEASE);
        const reaped = await s.store.reapExpired(REAPER, 10, LEASE);
        ctx.equal(idsOf(reaped), [id], "reaped");
        ctx.equal(reaped[0]?.cleanupAttempts, 0, "no cleanup failed yet");
        ctx.equal(await s.store.reapExpired(REAPER, 10, LEASE), [], "reaped once");
        ctx.equal(await s.store.settle("w", id, "completed"), false, "old worker's settle");
        ctx.equal([...(await s.store.renew("w", [id], LEASE)).keys()], [], "old worker's renew");
        ctx.equal(await s.store.claim("w2", 10, LEASE), [], "not queued again");
      },
    },
    {
      name: "the holder settles once, and a settled run is never reaped",
      async run(s, ctx) {
        const id = await s.enqueue("x");
        await s.store.claim("w", 1, LEASE);
        ctx.equal(await s.store.settle("other", id, "completed"), false, "not the holder");
        ctx.equal(await s.store.settle("w", id, "completed", { done: true }), true, "holder");
        ctx.equal(await s.store.settle("w", id, "failed"), false, "second settle");
        await s.pass(LEASE * 2);
        ctx.equal(await s.store.reapExpired(REAPER, 10, LEASE), [], "never reaped");
      },
    },
    {
      name: "an interrupted settle makes the run due for cleanup at once",
      async run(s, ctx) {
        const id = await s.enqueue("x");
        await s.store.claim("w", 1, LEASE);
        ctx.equal(await s.store.settle("w", id, "interrupted"), true, "settled");
        ctx.equal(
          idsOf(await s.store.reapExpired(REAPER, 10, LEASE)),
          [id],
          "reaped before the lease ends",
        );
      },
    },
    {
      name: "a reap leases the run to the reaper: renew extends it, and settle refuses it",
      async run(s, ctx) {
        const id = await s.enqueue("x");
        await s.store.claim("w", 1, LEASE);
        await s.pass(LEASE);
        const before = s.now();
        const [reaped] = await s.store.reapExpired(REAPER, 10, LEASE);
        ctx.equal(reaped?.id, id, "reaped");
        ctx.equal(reaped?.attempt, 1, "attempt unchanged");
        ctx.equal((reaped?.leaseUntil ?? 0) >= before + LEASE, true, "leaseUntil is the reap's");
        ctx.equal(await s.store.settle(REAPER, id, "completed"), false, "a reap is not settled");
        await s.pass(LEASE * 0.8);
        ctx.equal([...(await s.store.renew(REAPER, [id], LEASE)).keys()], [id], "renewed");
        await s.pass(LEASE * 0.8);
        ctx.equal(await s.store.reapExpired("other", 10, LEASE), [], "held while renewed");
        ctx.equal(await s.store.markCleaned("other", id), false, "not the reaper");
        ctx.equal(await s.store.scheduleCleanup("other", id, s.now()), false, "not the reaper");
        ctx.equal(await s.store.markCleaned(REAPER, id), true, "the reaper");
      },
    },
    {
      name: "concurrent reapers on a barrier never share a run",
      async run(s, ctx) {
        for (let i = 0; i < 20; i += 1) await s.enqueue({ n: i });
        await s.store.claim("w", 20, LEASE);
        await s.pass(LEASE);
        const barrier = Promise.withResolvers<void>();
        const reaps = Array.from({ length: 8 }, async (_, i) => {
          await barrier.promise;
          return s.store.reapExpired(`reaper-${i}`, 5, LEASE);
        });
        barrier.resolve();
        const ids = (await Promise.all(reaps)).flatMap((r) => r.map((job) => job.id));
        ctx.equal(new Set(ids).size, ids.length, "no run handed out twice");
        ctx.equal(ids.length, 20, "every run reaped once");
      },
    },
    {
      name: "a reap whose outcome is never recorded is reaped again once it lapses, and the late reaper is refused",
      async run(s, ctx) {
        const id = await s.enqueue("x");
        await s.store.claim("w", 1, LEASE);
        await s.pass(LEASE);
        ctx.equal(idsOf(await s.store.reapExpired("dead", 10, LEASE)), [id], "first reap");
        await s.pass(LEASE / 2);
        ctx.equal(await s.store.reapExpired(REAPER, 10, LEASE), [], "not while the reap holds");
        await s.pass(LEASE / 2);
        const again = await s.store.reapExpired(REAPER, 10, LEASE);
        ctx.equal(idsOf(again), [id], "reaped again");
        ctx.equal(again[0]?.cleanupAttempts, 0, "no failed cleanup recorded");
        ctx.equal(await s.store.markCleaned("dead", id), false, "late markCleaned");
        ctx.equal(await s.store.scheduleCleanup("dead", id, null), false, "late scheduleCleanup");
        ctx.equal(await s.store.markCleaned(REAPER, id), true, "the new reaper");
      },
    },
    {
      name: "a cleaned run is never reaped again, and its reaper records once",
      async run(s, ctx) {
        const id = await s.enqueue("x");
        await s.store.claim("w", 1, LEASE);
        await s.store.settle("w", id, "interrupted");
        ctx.equal(idsOf(await s.store.reapExpired(REAPER, 10, LEASE)), [id], "reaped");
        ctx.equal(await s.store.markCleaned(REAPER, id), true, "cleaned");
        ctx.equal(await s.store.markCleaned(REAPER, id), false, "second markCleaned");
        ctx.equal(
          await s.store.scheduleCleanup(REAPER, id, s.now()),
          false,
          "scheduleCleanup after",
        );
        await s.pass(LEASE * 100);
        ctx.equal(await s.store.reapExpired(REAPER, 10, LEASE), [], "never reaped again");
        ctx.equal(await s.store.claim("w2", 10, LEASE), [], "not queued again");
      },
    },
    {
      name: "reapExpired takes at most limit",
      async run(s, ctx) {
        for (let i = 0; i < 3; i += 1) await s.enqueue(i);
        await s.store.claim("w", 3, LEASE);
        await s.pass(LEASE);
        ctx.equal((await s.store.reapExpired(REAPER, 2, LEASE)).length, 2, "first reap");
        ctx.equal((await s.store.reapExpired(REAPER, 2, LEASE)).length, 1, "second reap");
      },
    },
    {
      name: "scheduleCleanup hides a row until nextAt, and null abandons it",
      async run(s, ctx) {
        const id = await s.enqueue("x");
        await s.store.claim("w", 1, LEASE);
        await s.pass(LEASE);
        ctx.equal(idsOf(await s.store.reapExpired(REAPER, 10, LEASE)), [id], "first reap");
        ctx.equal(await s.store.scheduleCleanup(REAPER, id, s.now() + 500), true, "recorded");
        await s.pass(499);
        ctx.equal(await s.store.reapExpired(REAPER, 10, LEASE), [], "hidden before nextAt");
        await s.pass(1);
        const again = await s.store.reapExpired(REAPER, 10, LEASE);
        ctx.equal(idsOf(again), [id], "due at nextAt");
        ctx.equal(again[0]?.cleanupAttempts, 1, "one failed cleanup recorded");
        ctx.equal(await s.store.scheduleCleanup(REAPER, id, null), true, "abandoned");
        await s.pass(LEASE * 100);
        ctx.equal(await s.store.reapExpired(REAPER, 10, LEASE), [], "abandoned");
        ctx.equal(await s.store.claim("w2", 10, LEASE), [], "not queued again");
      },
    },
  ],
);

/**
 * Registers leaseStoreContract with a test runner. `make` returns an empty store per case. `o.label` is
 * appended to the suite title ("lease-store"), so two stores in one run stay apart; `o.skip` and
 * `o.timeoutMs` are contract-kit's.
 */
export const describeLeaseStoreConformance = (
  make: () => LeaseStoreSubject | Promise<LeaseStoreSubject>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(leaseStoreContract, make, api, o);
