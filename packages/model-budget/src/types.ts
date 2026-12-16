export const CURRENCIES = ["EUR", "USD"] as const;
export interface Money {
  currency: Currency;
  micros: number;
}
export interface TokenRates {
  input: number;
  cachedInput: number;
  cacheWrite?: number;
  output: number;
} // per 1M tokens
export interface PriceEntry {
  tokens: TokenRates;
  units?: Readonly<Record<string, number>>;
  checkedAt: string;
  source: string;
}
export interface PriceTable {
  currency: Currency;
  models: Readonly<Record<string, PriceEntry>>;
}
export type PriceFailure = FailureOf<typeof PriceFailures>;
export interface Fx {
  convert(m: Money, to: Currency): Money;
}
export const PERIODS = ["day", "week", "month", "total"] as const;
export interface BudgetRule {
  pool: string;
  limit: Money;
  period: Period;
  timeZone: string;
  thresholds: readonly number[];
}
export interface PoolWindow {
  pool: string;
  since: number | null;
  limit: Money;
}
export interface Charge {
  key: string;
  account: string;
  pools: readonly string[];
  amount: Money;
  at: number;
  kind: string;
  details?: Json;
}
export type BudgetFailure = FailureOf<typeof BudgetFailures>;
export type BudgetStoreFailure = FailureOf<typeof BudgetStoreFailures>;
export interface BudgetStore {
  // atomic across all windows
  lookup(id: string): Promise<{ account: string; amount: Money } | undefined>;
  hold(h: {
    id: string;
    account: string;
    amount: Money;
    expiresAt: number;
    windows: readonly PoolWindow[];
  }): Promise<Result<void, BudgetStoreFailure>>;
  charge(
    c: Charge,
    windows: readonly PoolWindow[],
    holdId?: string,
  ): Promise<{ duplicate: boolean; totals: { pool: string; before: Money; after: Money }[] }>;
  release(holdId: string): Promise<void>;
  totals(pool: string, since: number | null): Promise<{ spent: Money; held: Money }>;
}
export interface BudgetStatus {
  percent: number;
  exhausted: boolean;
  resetsAt: number | null;
  pool: string;
} // never money
export interface ThresholdCrossed {
  account: string;
  pool: string;
  threshold: number;
  spent: Money;
  limit: Money;
  since: number | null;
}
export interface Budget {
  reserve(
    account: string,
    amount: Money,
    o: { ttlMs: number },
  ): Promise<Result<{ holdId: string }, BudgetFailure>>;
  settle(
    holdId: string,
    c: {
      key: string;
      account: string;
      kind: string;
      details?: Json;
      actual: Money | "unknown" | "none";
    },
  ): Promise<void>;
  charge(c: {
    key: string;
    account: string;
    kind: string;
    amount: Money;
    details?: Json;
  }): Promise<{ duplicate: boolean }>;
  status(account: string): Promise<BudgetStatus>;
}

import type { Json } from "@keel-kit/base";
import { defineFailures, type FailureOf, type Failures, type Result } from "@keel-kit/result";
import { z } from "zod";
export type Currency = (typeof CURRENCIES)[number];
export type Period = (typeof PERIODS)[number];
const money = z.object({ currency: z.enum(CURRENCIES), micros: z.int().nonnegative() });
const pool = z.string();
export const BudgetStoreFailures: Failures<{
  exhausted: { pool: string; spent: Money; held: Money };
}> = defineFailures({ exhausted: z.object({ pool, spent: money, held: money }) });
export const BudgetFailures: Failures<{ exhausted: { pool: string; status: BudgetStatus } }> =
  defineFailures({
    exhausted: z.object({
      pool,
      status: z.object({
        pool,
        percent: z.number(),
        exhausted: z.boolean(),
        resetsAt: z.number().nullable(),
      }),
    }),
  });
export const PriceFailures: Failures<{ unpriced: { models: string[] } }> = defineFailures({
  unpriced: z.object({ models: z.array(z.string()) }),
});
