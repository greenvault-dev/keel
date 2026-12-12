import { isInvariantError } from "@keel-kit/result";
import { describe, expect, it } from "vitest";
import { lockKeyFor, type Queryable, xactLock } from "../src/index.ts";
import { throwsInvariant } from "./support.ts";

describe("lockKeyFor", () => {
  it("is stable across releases: the first 8 bytes of SHA-256, signed", () => {
    // Recorded value: a change here moves every lock key and lets two releases migrate at once.
    expect(lockKeyFor("migrations")).toBe(-3058229681751119483n);
  });

  it("stays in the signed 64-bit range and separates namespaces", () => {
    const keys = ["a", "b", "tenant_1", "tenant_2"].map(lockKeyFor);
    expect(new Set(keys).size).toBe(keys.length);
    for (const k of keys) {
      expect(k >= -(2n ** 63n) && k < 2n ** 63n).toBe(true);
    }
  });

  it("treats an empty namespace as a bug", () => {
    throwsInvariant(() => lockKeyFor(""));
  });
});

describe("xactLock", () => {
  it("passes the key as a decimal string cast to bigint", async () => {
    const seen: unknown[][] = [];
    const q: Queryable = {
      async query(text, params) {
        seen.push([text, params]);
        return { rows: [], rowCount: 1 };
      },
    };
    await xactLock(q, -5n);
    expect(seen).toEqual([["select pg_advisory_xact_lock($1::bigint)", ["-5"]]]);
  });

  it("refuses a key outside int64", async () => {
    const q: Queryable = {
      query: async () => ({ rows: [], rowCount: 0 }),
    };
    const outcome = await xactLock(q, 2n ** 63n).catch((e: unknown) => e);
    expect(isInvariantError(outcome)).toBe(true);
  });
});
