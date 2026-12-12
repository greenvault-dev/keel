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
  /** The store's current time, epoch ms. */
  now(): number;
  /** Lets ms pass on the store's clock. */
  pass(ms: number): Promise<void>;
}

const LEASE = 1_000;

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
      name: "a lapsed lease is reaped once, and the old worker's settle returns false",
      async run(s, ctx) {
        const id = await s.enqueue("x");
        await s.store.claim("w", 1, LEASE);
        await s.pass(LEASE / 2);
        ctx.equal(await s.store.reapExpired(10), [], "not before it lapses");
        await s.pass(LEASE);
        const reaped = await s.store.reapExpired(10);
        ctx.equal(idsOf(reaped), [id], "reaped");
        ctx.equal(reaped[0]?.cleanupAttempts, 0, "no cleanup failed yet");
        ctx.equal(await s.store.reapExpired(10), [], "reaped once");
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
        ctx.equal(await s.store.reapExpired(10), [], "never reaped");
      },
    },
    {
      name: "an interrupted settle makes the run due for cleanup at once",
      async run(s, ctx) {
        const id = await s.enqueue("x");
        await s.store.claim("w", 1, LEASE);
        ctx.equal(await s.store.settle("w", id, "interrupted"), true, "settled");
        ctx.equal(idsOf(await s.store.reapExpired(10)), [id], "reaped before the lease ends");
      },
    },
    {
      name: "reapExpired takes at most limit",
      async run(s, ctx) {
        for (let i = 0; i < 3; i += 1) await s.enqueue(i);
        await s.store.claim("w", 3, LEASE);
        await s.pass(LEASE);
        ctx.equal((await s.store.reapExpired(2)).length, 2, "first reap");
        ctx.equal((await s.store.reapExpired(2)).length, 1, "second reap");
      },
    },
    {
      name: "scheduleCleanup hides a row until nextAt, and null abandons it",
      async run(s, ctx) {
        const id = await s.enqueue("x");
        await s.store.claim("w", 1, LEASE);
        await s.pass(LEASE);
        ctx.equal(idsOf(await s.store.reapExpired(10)), [id], "first reap");
        await s.store.scheduleCleanup(id, s.now() + 500);
        await s.pass(499);
        ctx.equal(await s.store.reapExpired(10), [], "hidden before nextAt");
        await s.pass(1);
        const again = await s.store.reapExpired(10);
        ctx.equal(idsOf(again), [id], "due at nextAt");
        ctx.equal(again[0]?.cleanupAttempts, 1, "one failed cleanup recorded");
        await s.store.scheduleCleanup(id, null);
        await s.pass(LEASE * 100);
        ctx.equal(await s.store.reapExpired(10), [], "abandoned");
        ctx.equal(await s.store.claim("w2", 10, LEASE), [], "not queued again");
      },
    },
  ],
);

export const describeLeaseStoreConformance = (
  make: () => LeaseStoreSubject | Promise<LeaseStoreSubject>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(leaseStoreContract, make, api, o);
