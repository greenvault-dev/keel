import { type Clock, systemClock } from "@keel-kit/base";
import { err, invariant, ok } from "@keel-kit/result";
import { type BudgetStore, BudgetStoreFailures, type Charge, type Currency } from "../types.ts";
export function memoryBudgetStore(
  clock: Pick<Clock, "now"> = systemClock,
  currency: Currency = "USD",
): BudgetStore {
  const holds = new Map<string, Parameters<BudgetStore["hold"]>[0]>(),
    rows = new Map<string, Charge>();
  function totals(pool: string, since: number | null) {
    let spent = 0,
      held = 0;
    for (const row of rows.values())
      if (row.pools.includes(pool) && (since === null || row.at >= since))
        spent += row.amount.micros;
    for (const h of holds.values())
      if (h.expiresAt > clock.now() && h.windows.some((w) => w.pool === pool))
        held += h.amount.micros;
    return { spent: { currency, micros: spent }, held: { currency, micros: held } };
  }
  return {
    async totals(pool, since) {
      return totals(pool, since);
    },
    async hold(h) {
      invariant(!holds.has(h.id) && currency === h.amount.currency, "invalid hold");
      for (const { pool, since, limit } of h.windows) {
        const { spent, held } = totals(pool, since);
        if (spent.micros + held.micros + h.amount.micros > limit.micros)
          return err(BudgetStoreFailures.make("exhausted", "Pool full", { pool, spent, held }));
      }
      holds.set(h.id, structuredClone(h));
      return ok();
    },
    async release(id) {
      holds.delete(id);
    },
    async lookup(id) {
      return structuredClone(holds.get(id));
    },
    async charge(c, windows, id) {
      invariant(c.amount.currency === currency, "wrong currency");
      if (id !== undefined) {
        if (holds.get(id)?.account !== c.account) return { duplicate: true, totals: [] };
        holds.delete(id);
      }
      if (rows.has(c.key)) return { duplicate: true, totals: [] };
      const entries = windows.map(({ pool, since }) => ({
        pool,
        since,
        before: totals(pool, since).spent,
      }));
      rows.set(c.key, structuredClone(c));
      return {
        duplicate: false,
        totals: entries.map(({ pool, before, since }) => ({
          pool,
          before,
          after: totals(pool, since).spent,
        })),
      };
    },
  };
}
