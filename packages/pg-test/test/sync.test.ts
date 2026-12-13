import { describe, expect, it } from "vitest";
import { barrier } from "../src/index.ts";
import { budgetProblem, connectionsNeeded, maxConnectionsFor } from "../src/server.ts";
import { advisoryLockTag } from "../src/sync.ts";

describe("barrier", () => {
  it("releases every party together once the last arrives", async () => {
    const b = barrier(3);
    const released: number[] = [];
    const first = b.arrive().then(() => released.push(1));
    const second = b.arrive().then(() => released.push(2));
    await Promise.resolve();
    expect(released).toEqual([]);
    await Promise.all([b.arrive().then(() => released.push(3)), first, second]);
    expect(released.toSorted((x, y) => x - y)).toEqual([1, 2, 3]);
  });

  it("refuses more arrivals than parties, and a party count below 1", () => {
    const b = barrier(1);
    void b.arrive();
    expect(() => b.arrive()).toThrow(/more arrivals/);
    expect(() => barrier(0)).toThrow(/at least 1/);
  });
});

describe("advisoryLockTag", () => {
  it.each([
    [1n, "0", "1"],
    [(5n << 32n) | 7n, "5", "7"],
    [-1n, "4294967295", "4294967295"],
    [-(2n ** 63n), "2147483648", "0"],
  ])("splits %s into classid and objid", (key, classid, objid) => {
    expect(advisoryLockTag(key)).toEqual({ classid, objid });
  });

  it("refuses a key outside int64", () => {
    expect(() => advisoryLockTag(2n ** 63n)).toThrow(/64-bit/);
  });
});

describe("connection budget", () => {
  it("needs every worker's pool plus the harness's own connections", () => {
    expect(connectionsNeeded({ workers: 8, poolMax: 4 })).toBe(37);
    expect(maxConnectionsFor(37)).toBe(100);
    expect(maxConnectionsFor(200)).toBe(213);
  });

  it("names the shortfall when the server allows fewer", () => {
    const limits = { maxConnections: 40, superuserReserved: 3, reserved: 0 };
    expect(budgetProblem(37, limits)).toBeUndefined();
    expect(budgetProblem(38, limits)).toMatch(/needs 38 connections .* allows 37/);
  });

  it.each([
    { workers: 0, poolMax: 4 },
    { workers: 2, poolMax: 1.5 },
  ])("refuses %j", (b) => {
    expect(() => connectionsNeeded(b)).toThrow(/whole number above 0/);
  });
});
