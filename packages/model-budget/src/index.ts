import type { Usage } from "@keel-kit/agent-contract";
import type { Clock, IdSource } from "@keel-kit/base";
import type { Logger } from "@keel-kit/log";
import { err, invariant, ok, type Result } from "@keel-kit/result";
import {
  type Budget,
  BudgetFailures,
  type BudgetRule,
  type BudgetStatus,
  type BudgetStore,
  type Currency,
  type Fx,
  type Money,
  type PriceEntry,
  type PriceFailure,
  PriceFailures,
  type PriceTable,
  type ThresholdCrossed,
} from "./types.ts";

export * from "./types.ts";

function amount(currency: Currency, micros: number): Money {
  invariant(Number.isSafeInteger(micros) && micros >= 0, "invalid micro-units");
  return { currency, micros };
}
/** Turn a reported US dollar cost into whole micro-units. */
export function moneyFromUsd(costUsd: number): Money {
  return amount("USD", Math.round(costUsd * 1e6));
}
export function definePriceTable(t: PriceTable): PriceTable {
  for (const p of Object.values(t.models)) {
    invariant(
      Number.isFinite(Date.parse(p.checkedAt)) && p.source.length > 0,
      "missing price provenance",
    );
    for (const rate of [...Object.values(p.tokens), ...Object.values(p.units ?? {})])
      invariant(Number.isFinite(rate) && rate >= 0, "invalid rate");
  }
  return t;
}
export function priceFor(t: PriceTable, model: string): PriceEntry | undefined {
  for (const key of [model, model.replace(/-\d{4}-\d\d-\d\d$/, "")])
    if (Object.hasOwn(t.models, key)) return t.models[key];
  return undefined;
}
export function assertPriced(t: PriceTable, ids: readonly string[]): Result<void, PriceFailure> {
  const models = ids.filter((id) => !priceFor(t, id));
  return models.length ? err(PriceFailures.make("unpriced", "Missing prices", { models })) : ok();
}
export function staleEntries(t: PriceTable, nowMs: number, maxAgeDays: number): string[] {
  return Object.entries(t.models)
    .filter(([, p]) => nowMs - Date.parse(p.checkedAt) >= 86400000 * maxAgeDays)
    .map(([id]) => id);
}
export function costOf(
  p: PriceEntry,
  m: { usage?: Usage; units?: Record<string, number> },
  c: Currency,
): Money {
  const t = p.tokens,
    u = m.usage;
  let total =
    (u?.inputTokens ?? 0) * t.input +
    (u?.cacheReadTokens ?? 0) * t.cachedInput +
    (u?.cacheWriteTokens ?? 0) * (t.cacheWrite ?? t.input) +
    (u?.outputTokens ?? 0) * t.output;
  for (const [k, n] of Object.entries(m.units ?? {})) {
    const rate = p.units?.[k];
    invariant(typeof rate === "number" && n >= 0, "invalid unit");
    total += n * rate * 1e6;
  }
  return amount(c, Math.ceil(total));
}
export function worstCase(
  p: PriceEntry,
  o: {
    inputChars: number;
    images?: number;
    maxOutputTokens: number;
    charsPerToken: number;
    imageTokens: number;
  },
  c: Currency,
): Money {
  const tokens = Math.ceil(o.inputChars / o.charsPerToken) + (o.images ?? 0) * o.imageTokens;
  return amount(
    c,
    Math.ceil(
      tokens * Math.max(p.tokens.input, p.tokens.cachedInput, p.tokens.cacheWrite ?? 0) +
        o.maxOutputTokens * p.tokens.output,
    ),
  );
}
export function fixedFx(rates: Partial<Record<`${Currency}->${Currency}`, number>>): Fx {
  return {
    convert(m, to) {
      const rate = m.currency === to ? 1 : rates[`${m.currency}->${to}`];
      invariant(rate !== undefined && rate > 0, "missing exchange rate");
      return amount(to, Math.round(m.micros * rate));
    },
  };
}
// Compare local calendar labels, then binary search the instants where they change.
// This also handles a skipped midnight. Weeks begin on Monday.
function windowFor(rule: BudgetRule, now: number) {
  const { pool, limit, period, timeZone } = rule;
  if (period === "total") return { pool, limit, since: null, resetsAt: null };
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
  });
  function label(ms: number) {
    const parts = Object.fromEntries(fmt.formatToParts(ms).map((p) => [p.type, Number(p.value)]));
    const day =
      Date.UTC(
        Number(parts["year"]),
        Number(parts["month"]) - 1,
        period === "month" ? 1 : Number(parts["day"]),
      ) / 86400000;
    return period === "week" ? Math.floor((day + 3) / 7) : day;
  }
  const current = label(now);
  function boundary(a: number, b: number, target: number) {
    while (b - a > 1) {
      const mid = Math.floor((a + b) / 2);
      if (label(mid) < target) a = mid;
      else b = mid;
    }
    return b;
  }
  const span = 33 * 86400000;
  return {
    pool,
    limit,
    since: boundary(now - span, now, current),
    resetsAt: boundary(now, now + span, current + 1),
  };
}
function status(w: ReturnType<typeof windowFor>, spent: Money, held: Money): BudgetStatus {
  const used = spent.micros + held.micros;
  return {
    pool: w.pool,
    resetsAt: w.resetsAt,
    percent: w.limit.micros ? (100 * used) / w.limit.micros : 100,
    exhausted: used >= w.limit.micros,
  };
}
export function createBudget(o: {
  store: BudgetStore;
  rules(account: string): readonly BudgetRule[];
  clock: Pick<Clock, "now">;
  ids: IdSource;
  fx?: Fx;
  onThreshold?(e: ThresholdCrossed): void;
  onRefused?(account: string, s: BudgetStatus): void;
  logger?: Logger;
}): Budget {
  const { store, fx = fixedFx({}) } = o;
  function plan(account: string) {
    const at = o.clock.now(),
      rules = o.rules(account),
      windows = rules.map((r) => windowFor(r, at)),
      currency = windows[0]?.limit.currency;
    invariant(
      currency &&
        windows.every(
          (w) =>
            w.limit.currency === currency &&
            w.limit.micros >= 0 &&
            Number.isSafeInteger(w.limit.micros),
        ) &&
        new Set(windows.map((w) => w.pool)).size === rules.length,
      "expected distinct pools in one currency",
    );
    return { windows, rules, at, currency };
  }
  async function charge(c: Parameters<Budget["charge"]>[0], holdId?: string) {
    const { windows, rules, at, currency } = plan(c.account);
    const result = await store.charge(
      { ...c, at, pools: windows.map((w) => w.pool), amount: fx.convert(c.amount, currency) },
      windows,
      holdId,
    );
    if (!result.duplicate)
      for (const { pool, before, after } of result.totals) {
        const rule = rules.find((r) => r.pool === pool),
          w = windows.find((x) => x.pool === pool);
        invariant(rule && w, "unknown pool");
        for (const threshold of new Set(rule.thresholds)) {
          const level = threshold * w.limit.micros;
          if (before.micros < level && after.micros >= level)
            o.onThreshold?.({
              pool,
              account: c.account,
              threshold,
              spent: after,
              limit: w.limit,
              since: w.since,
            });
        }
      }
    return { duplicate: result.duplicate };
  }
  return {
    charge: (c) => charge(c),
    async reserve(account, m, { ttlMs }) {
      const { windows, currency, at } = plan(account),
        holdId = o.ids.next();
      invariant(ttlMs > 0, "positive ttl required");
      const r = await store.hold({
        windows,
        amount: fx.convert(m, currency),
        account,
        id: holdId,
        expiresAt: at + ttlMs,
      });
      if (r.ok) return ok({ holdId });
      const { pool, spent, held } = r.error,
        w = windows.find((x) => x.pool === pool);
      invariant(w, "unknown pool");
      const s = status(w, spent, held);
      o.onRefused?.(account, s);
      return err(
        BudgetFailures.make("exhausted", "Reservation exceeds limit", { pool, status: s }),
      );
    },
    async settle(id, { actual, ...c }) {
      const hold = await store.lookup(id);
      if (!hold || hold.account !== c.account) return;
      if (actual === "none") return store.release(id);
      await charge({ ...c, amount: actual === "unknown" ? hold.amount : actual }, id);
    },
    async status(account) {
      const values = await Promise.all(
        plan(account).windows.map(async (w) => {
          const { spent, held } = await store.totals(w.pool, w.since);
          return status(w, spent, held);
        }),
      );
      return values.reduce((a, b) => (a.percent >= b.percent ? a : b));
    },
  };
}
