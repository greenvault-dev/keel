import { type Contract, defineContract, runContract, type TestApi } from "@keel-kit/contract-kit";
import type { BudgetStore, Money } from "./index.ts";

interface Subject {
  store: BudgetStore;
  now(): number;
  advance(ms: number): void;
}
const usd = (micros: number): Money => ({ currency: "USD", micros });
const shared = { pool: "shared", since: null, limit: usd(5) };
export const budgetStoreContract: Contract<Subject> = defineContract<Subject>("budget-store", [
  {
    name: "atomic nested reservations, expiry and release",
    async run(s, ctx) {
      const hold = (id: number) => {
        const account = String(id % 2);
        return s.store.hold({
          id: String(id),
          amount: usd(1),
          account,
          expiresAt: s.now() + 10,
          windows: [{ ...shared, pool: account, limit: usd(10) }, shared],
        });
      };
      const results = await Promise.all(Array.from({ length: 50 }, (_, i) => hold(i)));
      ctx.equal(results.filter((r) => r.ok).length, 5);
      for (const r of results) if (!r.ok) ctx.equal(r.error.pool, "shared");
      const id = String(results.findIndex((r) => r.ok));
      await s.store.release(id);
      await s.store.release(id);
      ctx.equal((await s.store.totals("shared", null)).held, usd(4));
      s.advance(10);
      ctx.equal((await s.store.totals("shared", null)).held, usd(0));
    },
  },
  {
    name: "one ledger row per key and atomic totals",
    async run(s, ctx) {
      const r = await Promise.all(
        ["a", "b", "a"].map((key) =>
          s.store.charge(
            { account: "a", at: s.now(), key, kind: "step", pools: ["shared"], amount: usd(2) },
            [shared],
          ),
        ),
      );
      ctx.equal(r.filter((x) => x.duplicate).length, 1);
      ctx.equal(
        r
          .flatMap((x) => x.totals.map((t) => [t.before.micros, t.after.micros]))
          .toSorted((a, b) => (a[0] ?? 0) - (b[0] ?? 0)),
        [
          [0, 2],
          [2, 4],
        ],
      );
    },
  },
]);
export function describeBudgetStoreConformance(
  make: () => Subject | Promise<Subject>,
  api: TestApi,
): void {
  runContract(budgetStoreContract, make, api);
}
