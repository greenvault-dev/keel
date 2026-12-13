// takePage: limits, the byte budget, at least one entry, and `more`, across chunk boundaries.
import type { Entry } from "@keel-kit/event-log";
import { describe, expect, it } from "vitest";
import { takePage } from "../src/page.ts";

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
