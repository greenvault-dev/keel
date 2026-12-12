import type { Random } from "@keel-kit/base";
import { seededRandom } from "@keel-kit/base/testing/random";
import { describe, expect, it } from "vitest";
import { formatCursor, isEpoch, parseCursor, randomEpoch } from "../src/cursor.ts";

describe("cursor text", () => {
  it("round-trips", () => {
    expect(parseCursor(formatCursor({ epoch: "abc234", seq: 42 }))).toEqual({
      epoch: "abc234",
      seq: 42,
    });
  });

  it.each([
    "abc",
    "abc.",
    ".5",
    "ABC.1",
    "abc.01",
    "abc.-1",
    "abc.1.5x",
    "a1.2",
    `${"a".repeat(27)}.1`,
    "abc.1e3",
  ])("refuses %s", (text) => {
    expect(parseCursor(text)).toBeUndefined();
  });

  it("splits at the last dot", () => {
    expect(parseCursor("abc.7")).toEqual({ epoch: "abc", seq: 7 });
    expect(parseCursor("ab.c.7")).toBeUndefined();
  });
});

const fill = (byte: number): Random => ({ bytes: (n) => new Uint8Array(n).fill(byte) });

describe("randomEpoch", () => {
  it("makes valid, distinct epochs from the injected randomness", () => {
    const next = randomEpoch(seededRandom(7));
    const a = next();
    const b = next();
    expect([isEpoch(a), isEpoch(b), a.length, a !== b]).toEqual([true, true, 26, true]);
    expect(randomEpoch(seededRandom(7))()).toBe(a);
  });

  it("encodes all 128 bits", () => {
    expect(randomEpoch(fill(0))()).toBe("a".repeat(26));
    expect(randomEpoch(fill(255))()).toBe(`${"7".repeat(25)}4`);
  });
});
