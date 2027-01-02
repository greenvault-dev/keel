import { compareRates } from "@keel-kit/metrics";
import { expect, it } from "vitest";
import {
  checkPaint,
  differenceRows,
  type FigureDrawing,
  type FigurePaint,
  rateGroups,
  rateRows,
  shareCurve,
} from "../src/index.ts";

const paint: FigurePaint = {
  ground: "#ffffff",
  text: "#111111",
  muted: "#555555",
  line: "#cccccc",
  quiet: "#eeeeee",
  series: ["#aa0000", "#007700", "#0000aa"],
  tone: { success: "#117711", warning: "#886600", danger: "#991111" },
  font: "sans-serif",
  radius: 4,
};
const frame = { paint, width: 700, label: "Example" };
const percent = (v: number): string => `${Math.round(v * 100)} %`;
const points = (v: number): string => `${Math.round(v * 100)} points`;
const words = (d: FigureDrawing): readonly string[] => d.nodes.flatMap((n) => n.text ?? []);

it("calls a change clear only among all rows shown, and judges it only when asked", () => {
  const labels = {
    base: ({ k, n }: { k: number; n: number }) => `${k} of ${n}`,
    percent,
    points,
    unclear: "no clear change",
    empty: "no data",
    now: "now",
    before: "before",
    interval: "range",
  };
  const row = { label: "A", now: { k: 56, n: 70 }, before: { k: 48, n: 80 } };
  const other = { label: "B", now: { k: 5, n: 10 }, before: { k: 5, n: 10 } };
  const empty = { label: "C", now: { k: 0, n: 0 } };
  const one = rateRows([{ ...row, better: "up" }], { ...frame, labels });
  expect(words(one)).toContain("20 points");
  expect(JSON.stringify(one.nodes)).toContain(paint.tone.success);
  expect(JSON.stringify(rateRows([row], { ...frame, labels }).nodes)).not.toContain(
    paint.tone.success,
  );
  const five = rateRows([row, other, other, other, other, empty], { ...frame, labels });
  expect(words(five)).not.toContain("20 points");
  // With a comparison from outside, the same row says the same thing in every figure.
  const [comparison] = compareRates(Array.from({ length: 5 }, () => row));
  const given = rateRows([{ ...row, ...(comparison && { comparison }) }], { ...frame, labels });
  expect(words(given)).not.toContain("20 points");
  const fresh = { label: "D", now: { k: 1, n: 2 }, before: { k: 0, n: 0 } };
  expect(words(rateRows([fresh], { ...frame, labels })).join(" ")).toContain("before: no data");
  expect(words(five)).toContain("no data");
});

it.each([300, 700])("adds ranges at %i px without moving anything", (width) => {
  const rows = [{ label: "A", rates: [{ k: 3, n: 9 }, { k: 3, n: 9 }, undefined] }];
  const labels = {
    count: ({ k }: { k: number }) => `${k}`,
    percent,
    empty: "none",
    interval: "range",
  };
  const o = { ...frame, width, groups: ["one", "two", "three"], labels };
  const plain = rateGroups(rows, o);
  const ranged = rateGroups(rows, { ...o, interval: true });
  expect(words(ranged)).toEqual([...words(plain), "range"]);
  expect(ranged.nodes).toEqual(expect.arrayContaining([...plain.nodes]));
  expect([ranged.height, ranged.hits]).toEqual([plain.height, plain.hits]);
  expect(() => rateGroups(rows, { ...o, groups: ["1", "2", "3", "4"] })).toThrow("one to three");
  const { interval: _, ...unnamed } = labels;
  expect(() => rateGroups(rows, { ...o, labels: unnamed, interval: true })).toThrow("a name");
});

it("says in words what a ring and a filled mark mean", () => {
  const [clear, unclear, unknown] = compareRates([
    { now: { k: 30, n: 40 }, before: { k: 10, n: 40 } },
    { now: { k: 22, n: 40 }, before: { k: 20, n: 40 } },
    { now: { k: 1, n: 2 }, before: { k: 0, n: 0 } },
  ]);
  if (!clear || !unclear || !unknown) throw new Error("three comparisons");
  const drawing = differenceRows(
    [
      { label: "A", comparison: clear, better: "up" },
      { label: "B", comparison: unclear, better: "up" },
      { label: "C", comparison: unknown },
    ],
    { ...frame, labels: { points, unclear: "not clear", empty: "no data" } },
  );
  expect(words(drawing)).toEqual(
    expect.arrayContaining(["50 points", "5 points, not clear", "no data"]),
  );
});

it("reads the shares of a curve at the limit, both ways round", () => {
  const groups = [{ label: "A", seconds: [1, 2, 3, Number.POSITIVE_INFINITY] }];
  const labels = { percent, seconds: (s: number) => `${s} s`, axis: "time", empty: "none" };
  const o = { ...frame, labels, upTo: 10 };
  expect(words(shareCurve(groups, { ...o, shows: "within", limit: 2 }))).toContain("A: 50 % (2 s)");
  const none = { label: "B", seconds: [] };
  const open = words(shareCurve([...groups, none], { ...o, shows: "open" }));
  expect(open).toEqual(expect.arrayContaining(["A: 25 % (10 s)", "B: none"]));
  const many = { label: "A", seconds: Array.from({ length: 50_000 }, (_, i) => i / 5000) };
  const curve = shareCurve([many], { ...o, shows: "within" });
  expect(JSON.stringify(curve).length).toBeLessThan(100_000);
  const wrong = [{ label: "A", seconds: [1, Number.NaN] }];
  expect(() => shareCurve(wrong, { ...o, shows: "within" })).toThrow("NaN");
});

it("finds weak and similar colours and names what it cannot check", () => {
  expect(checkPaint(paint)).toEqual({ issues: [], unchecked: [] });
  const weak = checkPaint({
    ...paint,
    muted: "#bbbbbb",
    text: "var(--text)",
    series: ["#aa0000", "#a90101", "#0000aa"],
  });
  expect(weak.unchecked).toEqual(["text"]);
  expect(weak.issues.map((i) => [i.kind, ...i.between])).toEqual([
    ["contrast", "muted", "ground"],
    ["distance", "series[0]", "series[1]"],
  ]);
});
