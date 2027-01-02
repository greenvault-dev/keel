import { expect, it } from "vitest";
import {
  compareRates,
  expectedCount,
  expectedValue,
  fisherExact,
  percentile,
  type Rate,
  rateDifference,
  rateInterval,
  shareWithin,
  spread,
} from "../src/index.ts";

const of = (k: number, n: number): Rate => ({ k, n });

// Reference values: statsmodels (wilson, newcomb, holm) and scipy (fisher_exact).
it.each([
  [0, 20, 0, 0.1611251581],
  [1, 30, 0.0059085904, 0.1667039099],
  [5, 10, 0.2365930905, 0.7634069095],
  [20, 20, 0.8388748419, 1],
  [80, 250, 0.2652746587, 0.3801733291],
])("the interval of %i of %i", (k, n, low, high) => {
  const interval = rateInterval(of(k, n));
  expect(interval?.low).toBeCloseTo(low, 9);
  expect(interval?.high).toBeCloseTo(high, 9);
});

it.each([
  [48, 80, 56, 70, 0.0524314724, 0.333872654, 0.0125211297],
  [3, 10, 9, 10, 0.1705227239, 0.8090179735, 0.0197666111],
  [0, 30, 5, 60, -0.0396070838, 0.1806894202, 0.1649246581],
  [0, 10, 0, 10, -0.2775327999, 0.2775327999, 1],
  [0, 10, 10, 10, 0.6075093504, 1, 0.0000108251],
  [20, 40, 22, 40, -0.161945856, 0.2557649698, 0.8230363639],
  [4, 20, 11, 20, 0.0501799942, 0.5758996571, 0.0483720651],
])("the change from %i of %i to %i of %i", (k, n, j, m, low, high, p) => {
  const difference = rateDifference(of(j, m), of(k, n));
  expect(difference?.low).toBeCloseTo(low, 9);
  expect(difference?.high).toBeCloseTo(high, 9);
  expect(fisherExact(of(j, m), of(k, n))).toBeCloseTo(p, 9);
});

it("decides over all comparisons read together, and not at all on an empty base", () => {
  const first = { before: of(48, 80), now: of(56, 70) };
  const rest = [
    { before: of(3, 10), now: of(9, 10) },
    { before: of(10, 40), now: of(30, 40) },
    { before: of(20, 40), now: of(22, 40) },
    { before: of(4, 20), now: of(11, 20) },
  ];
  expect(compareRates([first])[0]?.distinguishable).toBe(true);
  const all = compareRates([first, { before: of(0, 0), now: of(3, 9) }, ...rest]);
  expect(all.map((c) => c.distinguishable)).toEqual([false, undefined, false, true, false, false]);
  expect(all[0]?.p).toBeCloseTo(0.050084519, 8);
  expect(all[0]?.comparisons).toBe(5);
  expect(all[1]).toMatchObject({ difference: undefined, p: undefined });
  expect(rateInterval(of(0, 0))).toBeUndefined();
  expect(() => rateInterval(of(3, 2))).toThrow("0 <= k <= n");
});

it("expects more spread when earlier periods varied more, and none without history", () => {
  const steady = [20, 22, 19, 21, 20, 18, 21, 19].map((k) => of(k, 100));
  const jumpy = [5, 40, 12, 33, 8, 30, 6, 26].map((k) => of(k, 100));
  const a = expectedCount(steady, 100);
  const b = expectedCount(jumpy, 100);
  if (!a.ok || !b.ok) throw new Error("enough history");
  expect(a.value).toEqual({ low: 12, high: 29, n: 100, periods: 8 });
  expect(b.value.low).toBeLessThan(a.value.low);
  expect(b.value.high).toBeGreaterThan(a.value.high);
  expect(expectedCount([...steady.slice(1), of(0, 0)], 100)).toMatchObject({
    ok: false,
    error: { kind: "not_enough_history", periods: 7 },
  });
  expect(expectedValue([3, 1, 2, 5, 4, 2, 3, 3])).toMatchObject({ value: { low: 1, high: 5 } });
});

it("gives a range even when every period was all or nothing", () => {
  const swings = [0, 100, 0, 100, 0, 100, 0, 100].map((k) => of(k, 100));
  expect(expectedCount(swings, 100)).toMatchObject({ value: { low: 0, high: 100 } });
  const uneven = [of(20, 1000), ...[6, 7, 5, 8, 6, 7, 5].map((k) => of(k, 10))];
  expect(expectedCount(uneven, 100).ok).toBe(true);
});

it("reports spreads and shares over a limit", () => {
  expect(percentile([4, 1, 3, 2], 0.5)).toBe(2.5);
  expect(spread([])).toBeUndefined();
  expect(spread([1, 2, Number.POSITIVE_INFINITY])?.max).toBe(Number.POSITIVE_INFINITY);
  expect(spread([1, 2, 9])).toMatchObject({ n: 3, median: 2, max: 9 });
  expect(shareWithin([1, 2, 9], 2, "replies")).toEqual({ k: 2, n: 3, base: "replies" });
});
