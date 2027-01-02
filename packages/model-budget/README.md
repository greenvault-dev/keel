# @keel-kit/model-budget

## Purpose

Reserve credit across an account and shared pools, then book one charge per unique key. Money uses whole micro-units, millionths of the currency: `micros: 10_000` is one cent. Use `moneyFromUsd(0.1)` for an amount in dollars. Status reports the highest utilization as a percentage.

## Install

```sh
pnpm add @keel-kit/model-budget @keel-kit/agent-contract @keel-kit/base @keel-kit/result @keel-kit/log zod
```

Use `./agent` for the per-step and per-turn meters. Sources and check dates live in `./tables/anthropic` and `./tables/openai`.

## API

```js
import { createBudget, moneyFromUsd } from "@keel-kit/model-budget";
import { memoryBudgetStore } from "@keel-kit/model-budget/testing/budget-store";
import { systemClock as clock, systemIds as ids } from "@keel-kit/base";
const budget = createBudget({ ids, clock, store: memoryBudgetStore(clock), rules: (account) => [
  { pool: "team:" + account, limit: moneyFromUsd(0.1), period: "day", timeZone: "UTC", thresholds: [0.8] }
] });
const hold = await budget.reserve("a", moneyFromUsd(0.02), { ttlMs: 30000 });
if (hold.ok) await budget.settle(hold.value.holdId, { account: "a", key: ids.next(), kind: "step", actual: "unknown" });
console.log(await budget.status("a"));
```

`rules` returns the limits of one account. Give each account a pool of its own, as above, or name the same pool for accounts that share a limit. A refused `reserve` carries the status with `resetsAt`, for the answer to the person.

The package ships one store, `memoryBudgetStore`, under `./testing/budget-store`. It serves a single process and forgets on restart. For more than one process or a lasting count, implement the store on your database.

## Seams

Implement BudgetStore with an atomic reservation across all windows, unique ledger keys, atomic hold consumption and before/after totals. Lookup must allow late settlements even when a hold no longer counts toward admission. Use one ledger currency and pass fixedFx for conversion. Pool names are global. Monday begins the week. Thresholds are fractions. A direct charge records actual spend even if it exceeds the limit.

## Testing

Run `describeBudgetStoreConformance` from `./testing` with a fresh store, a clock reader and an advance function. The memory implementation is single-process. Validate a persistent implementation under concurrent transactions before enabling admission.

## Lessons

A step needs a stable session key in context and a priced request model. Use stepMeter with Messages or turnMeter with an engine backend. Charging both for one conversation double counts it. Set TTL above the maximum expected request duration. The reservation estimate depends on supplied character and image factors. Settling unknown charges the hold and none releases it. Token prices are currency units per million tokens, unit rates are per unit, and the total rounds up to micro-units. Shipped prices cover standard traffic and the five-minute cache write tier. Check custom tables with assertPriced and staleEntries.
