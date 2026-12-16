import { describeModelStepMeterConformance, METER_REQUEST } from "@keel-kit/agent-contract/testing";
import { fakeClock } from "@keel-kit/base/testing/clock";
import { sequentialIds } from "@keel-kit/base/testing/ids";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { expect, it } from "vitest";
import { stepMeter, turnMeter } from "../src/agent.ts";
import {
  costOf,
  createBudget,
  fixedFx,
  type Money,
  type Period,
  staleEntries,
} from "../src/index.ts";
import { anthropic } from "../src/tables/anthropic.ts";
import { openai } from "../src/tables/openai.ts";
import { memoryBudgetStore } from "../src/testing/budget-store.ts";
import { describeBudgetStoreConformance } from "../src/testing.ts";

const usd = (micros: number): Money => ({ currency: "USD", micros });
function example(period: Period = "total") {
  const clock = fakeClock({ now: Date.parse("2026-03-29T04:00Z") }),
    store = memoryBudgetStore(clock);
  let limit = 10000;
  const crossed: number[] = [];
  const budget = createBudget({
    store,
    clock,
    ids: sequentialIds("hold"),
    rules: () => [
      { pool: "pool", period, limit: usd(limit), timeZone: "Europe/Madrid", thresholds: [0.8] },
    ],
    onThreshold: (e) => crossed.push(e.threshold),
    fx: fixedFx({ "EUR->USD": 2 }),
  });
  return {
    budget,
    store,
    now: () => clock.now(),
    advance: (n: number) => clock.set(clock.now() + n),
    crossed,
    set: (v: number) => {
      limit = v;
    },
    spent: async () => (await store.totals("pool", null)).spent.micros,
  };
}
describeBudgetStoreConformance(example, vitestApi);
describeModelStepMeterConformance(() => {
  const { budget, set, spent } = example();
  return {
    spent,
    exhaust: () => set(0),
    meter: stepMeter({
      budget,
      account: (k) => k,
      prices: {
        currency: "USD",
        models: {
          [METER_REQUEST.model]: {
            tokens: { input: 1, cachedInput: 1, output: 2 },
            checkedAt: "2026-12-16",
            source: "fixture",
          },
        },
      },
      holdTtlMs: 1000,
      charsPerToken: 2,
      imageTokens: 0,
    }),
  };
}, vitestApi);
it("one threshold crossing for concurrent unknown settlements, new levels after a limit change", async () => {
  const { budget, set, crossed, spent } = example();
  await Promise.all(
    ["a", "b"].map(async (key) => {
      const r = await budget.reserve("a", { currency: "EUR", micros: 2000 }, { ttlMs: 100 });
      if (!r.ok) throw new Error(r.error.message);
      await budget.settle(r.value.holdId, { key, account: "a", kind: "turn", actual: "unknown" });
    }),
  );
  expect(await spent()).toBe(8000);
  expect(crossed).toEqual([0.8]);
  set(11000);
  await budget.charge({ account: "a", key: "c", amount: usd(900), kind: "step" });
  set(5000);
  expect(await budget.status("a")).toEqual({
    pool: "pool",
    percent: 178,
    exhausted: true,
    resetsAt: null,
  });
  expect(crossed).toEqual([0.8, 0.8]);
});
it("resets on local Monday after the short DST Sunday", async () => {
  for (const p of ["week", "day"] as const)
    expect((await example(p).budget.status("a")).resetsAt).toBe(Date.parse("2026-03-29T22:00Z"));
});
it("books a lost turn and charges a replay once", async () => {
  const { budget, spent } = example();
  const m = turnMeter({ budget, account: (k) => k, perTurnReserve: usd(100), holdTtlMs: 1000 });
  await m.admit("a");
  await m.tap("a", [
    { type: "turn_started", turnId: "one", clientIds: ["a"] },
    { type: "session_exited", resumable: true, reason: "crashed" },
  ]);
  await m.admit("a");
  const end = {
    type: "turn_ended",
    turnId: "two",
    outcome: "completed",
    costUsd: 0.00005,
  } as const;
  await m.tap("a", [{ type: "turn_started", turnId: "two", clientIds: ["a"] }, end, end]);
  expect(await spent()).toBe(150);
});
it("list prices are fresh for 120 days and use separate cache rates", () => {
  for (const [table, golden] of [
    [anthropic, 22050],
    [openai, 6075],
  ] as const) {
    expect(staleEntries(table, Date.now(), 120)).toEqual([]);
    for (const p of Object.values(table.models))
      expect(
        costOf(
          p,
          {
            usage: {
              inputTokens: 1000,
              cacheReadTokens: 1000,
              cacheWriteTokens: 1000,
              outputTokens: 1000,
            },
          },
          "USD",
        ),
      ).toEqual(usd(golden));
  }
});
