// The shared store rules: takePage (limits, the byte budget, at least one entry, and `more`, across chunk
// boundaries), the page limits, the producer rule and the name and text rules.
import { describe, expect, it } from "vitest";
import {
  checkBodyText,
  checkName,
  checkPageLimits,
  checkProducer,
  type Entry,
  isDuplicateBatch,
  isStorableText,
  MAX_NAME_BYTES,
  nameProblem,
  takePage,
  unstorableTextAt,
} from "../src/index.ts";

/** Entries 1..n whose bodies are 20 bytes of JSON each ({"type":"t","x":"N"} with N one digit). */
type Body = { type: string; x: string };
const rows = (n: number): Entry<Body>[] =>
  Array.from({ length: n }, (_, i) => ({
    seq: i + 1,
    pos: i + 1,
    at: 0,
    v: 1,
    body: { type: "t", x: `${i % 10}` },
  }));

function source(all: Entry<Body>[]) {
  const asked: number[] = [];
  const next = async (after: Entry<Body> | undefined, count: number): Promise<Entry<Body>[]> => {
    asked.push(count);
    const from = after === undefined ? 0 : all.indexOf(after) + 1;
    return all.slice(from, from + count);
  };
  return { next, asked };
}

describe("takePage", () => {
  it.each([
    // [label, entries, limit, maxBytes, chunk, taken, more]
    ["the limit ends a page with more", 5, 3, 1_000, 100, 3, true],
    ["exactly the limit has no more", 3, 3, 1_000, 100, 3, false],
    ["the byte budget ends a page", 5, 10, 45, 100, 2, true],
    ["one oversized entry still goes", 2, 10, 5, 100, 1, true],
    ["an empty scope", 0, 10, 1_000, 100, 0, false],
    ["chunks continue the page", 7, 10, 1_000, 2, 7, false],
    ["chunks stop at the limit", 7, 5, 1_000, 2, 5, true],
  ] as const)("%s", async (_label, n, limit, maxBytes, chunk, taken, more) => {
    const all = rows(n);
    const { next } = source(all);
    const page = await takePage(next, { limit, maxBytes }, chunk);
    expect([page.taken.map((e) => e.seq), page.more]).toEqual([
      all.slice(0, taken).map((e) => e.seq),
      more,
    ]);
  });

  it("asks for one row past the limit and no more", async () => {
    const { next, asked } = source(rows(50));
    await takePage(next, { limit: 3, maxBytes: 1_000 }, 100);
    expect(asked).toEqual([4]);
  });
});

describe("checkPageLimits", () => {
  it("accepts whole limits from 1 and byte budgets from 0, and throws otherwise", () => {
    expect(() => checkPageLimits({ limit: 1, maxBytes: 0 })).not.toThrow();
    for (const bad of [
      { limit: 0, maxBytes: 10 },
      { limit: 1.5, maxBytes: 10 },
      { limit: 1, maxBytes: -1 },
      { limit: 1, maxBytes: Number.NaN },
    ])
      expect(() => checkPageLimits(bad)).toThrow();
  });
});

describe("the producer rule", () => {
  it("passes a whole batch through and throws on a fractional one", () => {
    expect(checkProducer(undefined)).toBeUndefined();
    expect(checkProducer({ producer: { id: "p", batch: 3 } })).toEqual({ id: "p", batch: 3 });
    expect(() => checkProducer({ producer: { id: "p", batch: 1.5 } })).toThrow();
  });

  it("calls a batch at or below the last landed one a duplicate", () => {
    expect(isDuplicateBatch(undefined, 1)).toBe(false);
    expect(isDuplicateBatch(2, 2)).toBe(true);
    expect(isDuplicateBatch(2, 1)).toBe(true);
    expect(isDuplicateBatch(2, 3)).toBe(false);
  });
});

describe("the name and text rules", () => {
  it("names what is wrong with a name, and nothing for a good one", () => {
    expect(nameProblem("k")).toBeUndefined();
    expect(nameProblem("x".repeat(MAX_NAME_BYTES))).toBeUndefined();
    expect(nameProblem("")).toBe("must be a non-empty string");
    expect(nameProblem(3)).toBe("must be a non-empty string");
    expect(nameProblem("a\u0000b")).toBe("may not hold U+0000 or a lone surrogate");
    expect(nameProblem("a\ud800")).toBe("may not hold U+0000 or a lone surrogate");
    expect(nameProblem(`${"x".repeat(MAX_NAME_BYTES - 1)}ä`)).toBe(
      `is longer than ${MAX_NAME_BYTES} bytes in UTF-8`,
    );
    expect(() => checkName("", "a key")).toThrow("a key must be a non-empty string");
  });

  it("finds the path of the first string or property name no store keeps", () => {
    expect(isStorableText("😀")).toBe(true);
    expect(isStorableText("\udfff")).toBe(false);
    expect(unstorableTextAt({ type: "t", list: [1, null, { ä: "😀" }] })).toBe(undefined);
    expect(unstorableTextAt({ type: "t", list: ["ok", "a\u0000"] })).toEqual(["list", 1]);
    expect(unstorableTextAt({ type: "t", nested: { "a\ud800": 1 } })).toEqual([
      "nested",
      "a\ud800",
    ]);
    expect(unstorableTextAt("\u0000")).toEqual([]);
    expect(() => checkBodyText({ type: "t", text: "\u0000" })).toThrow(
      "a body holds a string with U+0000 or a lone surrogate",
    );
  });
});
