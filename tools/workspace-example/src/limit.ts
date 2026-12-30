// What a task may use while the workspace has a limit. The prices are invented and the script counts letters, so only
// the share that is used means something. Nobody sees an amount.
import type { DatabaseSync } from "node:sqlite";
import type { MessagesClient, ModelStepMeter } from "@keel-kit/agent-contract/messages";
import { type Clock, systemIds } from "@keel-kit/base";
import {
  type BudgetStore,
  BudgetStoreFailures,
  type Currency,
  createBudget,
  definePriceTable,
  type Money,
  type PriceTable,
} from "@keel-kit/model-budget";
import { stepMeter } from "@keel-kit/model-budget/agent";
import { err, invariant, ok } from "@keel-kit/result";
import { type SqliteMigration, transaction } from "@keel-kit/sqlite-kit";

export const limitMigration = (id: number): SqliteMigration => ({
  id,
  name: "limit",
  up: `CREATE TABLE budget_hold(
     id TEXT NOT NULL, pool TEXT NOT NULL, account TEXT NOT NULL, micros INTEGER NOT NULL, expires INTEGER NOT NULL,
     PRIMARY KEY(id,pool)
   ) STRICT;
   CREATE INDEX budget_hold_pool ON budget_hold(pool);
   CREATE TABLE budget_charge(
     key TEXT NOT NULL, pool TEXT NOT NULL, account TEXT NOT NULL, micros INTEGER NOT NULL, at INTEGER NOT NULL,
     PRIMARY KEY(key,pool)
   ) STRICT;
   CREATE INDEX budget_charge_pool ON budget_charge(pool,at);`,
});

/** Holds and charges in SQLite, one row for each pool, so a restart forgets nothing. */
export function sqliteBudgetStore(
  db: DatabaseSync,
  clock: Pick<Clock, "now">,
  currency: Currency = "USD",
): BudgetStore {
  const spentIn = db.prepare(
    "SELECT COALESCE(SUM(micros),0) AS micros FROM budget_charge WHERE pool=? AND at>=?",
  );
  const heldIn = db.prepare(
    "SELECT COALESCE(SUM(micros),0) AS micros FROM budget_hold WHERE pool=? AND expires>?",
  );
  const holdOf = db.prepare("SELECT account,micros FROM budget_hold WHERE id=? LIMIT 1");
  const addHold = db.prepare("INSERT INTO budget_hold VALUES(?,?,?,?,?)");
  const dropHold = db.prepare("DELETE FROM budget_hold WHERE id=?");
  const chargeOf = db.prepare("SELECT 1 FROM budget_charge WHERE key=? LIMIT 1");
  const addCharge = db.prepare("INSERT INTO budget_charge VALUES(?,?,?,?,?)");
  const money = (micros: unknown): Money => ({ currency, micros: Number(micros) });
  const spent = (pool: string, since: number | null) =>
    money(spentIn.get(pool, since ?? 0)?.micros);
  const totals = (pool: string, since: number | null) => ({
    spent: spent(pool, since),
    held: money(heldIn.get(pool, clock.now())?.micros),
  });
  return {
    async totals(pool, since) {
      return totals(pool, since);
    },
    async lookup(id) {
      const row = holdOf.get(id);
      return row && { account: String(row.account), amount: money(row.micros) };
    },
    async hold({ id, account, amount, expiresAt, windows }) {
      invariant(amount.currency === currency, "wrong currency");
      return transaction(db, () => {
        for (const { pool, since, limit } of windows) {
          const now = totals(pool, since);
          if (now.spent.micros + now.held.micros + amount.micros > limit.micros)
            return err(BudgetStoreFailures.make("exhausted", "Pool full", { pool, ...now }));
        }
        for (const { pool } of windows) addHold.run(id, pool, account, amount.micros, expiresAt);
        return ok();
      });
    },
    async release(id) {
      dropHold.run(id);
    },
    async charge({ key, account, amount, at }, windows, holdId) {
      invariant(amount.currency === currency, "wrong currency");
      return transaction(db, () => {
        if (holdId !== undefined) {
          if (holdOf.get(holdId)?.account !== account) return { duplicate: true, totals: [] };
          dropHold.run(holdId);
        }
        if (chargeOf.get(key)) return { duplicate: true, totals: [] };
        const before = windows.map(({ pool, since }) => spent(pool, since));
        for (const { pool } of windows) addCharge.run(key, pool, account, amount.micros, at);
        return {
          duplicate: false,
          totals: windows.map(({ pool, since }, i) => ({
            pool,
            before: before[i] ?? money(0),
            after: spent(pool, since),
          })),
        };
      });
    },
  };
}

export const MODEL = "script";
const CHARS_PER_TOKEN = 4;
const prices: PriceTable = definePriceTable({
  currency: "USD",
  models: {
    [MODEL]: {
      tokens: { input: 1, cachedInput: 1, output: 5 },
      checkedAt: "2026-12-30",
      source: "Invented for this example",
    },
  },
});
/** What a task gets at first. A check of the shift report needs more, so it can be seen at its limit. */
const ALLOWANCE = 22_000;
/** What it gets on top of what it has used, each time somebody raises the limit. It is enough to finish. */
const RAISE = 2 * ALLOWANCE;

const tokens = (value: unknown) => Math.ceil(JSON.stringify(value).length / CHARS_PER_TOKEN);
/** A script reports no use, so its letters are counted. */
export function counting(client: MessagesClient): MessagesClient {
  return {
    async *stream(request, signal) {
      for await (const chunk of client.stream(request, signal))
        yield chunk.type === "done"
          ? {
              ...chunk,
              usage: { inputTokens: tokens(request), outputTokens: tokens(chunk.message) },
            }
          : chunk;
    },
  };
}

export interface LimitOptions {
  db: DatabaseSync;
  clock: Clock;
  /** Without a limit the use is still written down. */
  isOn(this: void): boolean;
  /** The limit of a task in micro-units, once somebody has raised it. */
  raised: { get(key: string): number | undefined; put(key: string, micros: number): void };
}
/** One pool for each task. */
export function createLimits({ db, clock, isOn, raised }: LimitOptions) {
  const store = sqliteBudgetStore(db, clock);
  const budget = createBudget({
    store,
    clock,
    ids: systemIds,
    rules: (key) => [
      {
        pool: key,
        period: "total",
        timeZone: "UTC",
        thresholds: [],
        limit: {
          currency: "USD",
          micros: isOn() ? (raised.get(key) ?? ALLOWANCE) : Number.MAX_SAFE_INTEGER,
        },
      },
    ],
  });
  const meter: ModelStepMeter = stepMeter({
    budget,
    prices,
    account: (key) => key,
    holdTtlMs: 60_000,
    charsPerToken: CHARS_PER_TOKEN,
    imageTokens: 1500,
  });
  return {
    meter,
    /** From 0 to 1. */
    used: async (key: string): Promise<number> =>
      Math.min(1, (await budget.status(key)).percent / 100),
    /** Gives the task more room. A second press changes nothing. */
    async raise(key: string): Promise<void> {
      const { spent } = await store.totals(key, null);
      raised.put(key, spent.micros + RAISE);
    },
  };
}
