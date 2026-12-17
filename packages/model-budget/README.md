# @keel-kit/model-budget

## Purpose

Reserve credit across an account and shared pools, then book one charge per unique key. Money uses whole micro-units. Use `moneyFromUsd(costUsd)` to convert a reported dollar cost. Status reports the highest utilization as a percentage.

## Install

Install `@keel-kit/model-budget` and its peers. Use `./agent` for the per-step and per-turn meters. Sources and check dates live in `./tables/anthropic` and `./tables/openai`.

## API

```js
import { createBudget } from "@keel-kit/model-budget";
import { memoryBudgetStore } from "@keel-kit/model-budget/testing/budget-store";
import { systemClock as clock, systemIds as ids } from "@keel-kit/base";
const budget = createBudget({ ids, clock, store: memoryBudgetStore(clock), rules: () => [
  { pool: "team", limit: { currency: "USD", micros: 10000 }, period: "day", timeZone: "UTC", thresholds: [0.8] }
] });
const hold = await budget.reserve("a", { currency: "USD", micros: 2000 }, { ttlMs: 30000 });
if (hold.ok) await budget.settle(hold.value.holdId, { account: "a", key: ids.next(), kind: "step", actual: "unknown" });
console.log(await budget.status("a"));
```

## Seams

Implement BudgetStore with an atomic reservation across all windows, unique ledger keys, atomic hold consumption and before/after totals. Lookup must allow late settlements even when a hold no longer counts toward admission. Use one ledger currency and pass fixedFx for conversion. Pool names are global. Monday begins the week. Thresholds are fractions. A direct charge records actual spend even if it exceeds the limit.

## Testing

Run `describeBudgetStoreConformance` from `./testing` with a fresh store, a clock reader and an advance function. The memory implementation is single-process. Validate a persistent implementation under concurrent transactions before enabling admission.

## Lessons

A step needs a stable session key in context and a priced request model. Use stepMeter with Messages or turnMeter with an engine backend. Charging both for one conversation double counts it. Set TTL above the maximum expected request duration. The reservation estimate depends on supplied character and image factors. Settling unknown charges the hold and none releases it. Token prices are currency units per million tokens, unit rates are per unit, and the total rounds up to micro-units. Shipped prices cover standard traffic and the five-minute cache write tier. Check custom tables with assertPriced and staleEntries.
