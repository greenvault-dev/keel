import { InvariantError } from "@keel-kit/result/invariant";
import { describe, expect, it } from "vitest";
import { dueSlots, type Schedule } from "../src/index.ts";

const SLOT = Date.UTC(2026, 0, 5, 9, 0); // 09:00 UTC, a slot of "0 9 * * *" in UTC
const MINUTE = 60_000;

const daily = (over: Partial<Schedule> = {}): Schedule => ({
  name: "digest",
  cron: "0 9 * * *",
  zone: "UTC",
  enabledAt: 0,
  ...over,
});

describe("dueSlots", () => {
  it("returns the latest slot within the lookback with its idempotency key", () => {
    expect(dueSlots([daily()], SLOT + 30_000, { lookbackMs: MINUTE })).toEqual({
      due: [{ name: "digest", slot: SLOT, key: "digest@2026-01-05T09:00:00.000Z" }],
      invalid: [],
    });
  });

  it("includes a slot exactly lookbackMs old", () => {
    expect(dueSlots([daily()], SLOT + MINUTE, { lookbackMs: MINUTE }).due).toHaveLength(1);
  });

  it("drops a slot one millisecond older than the lookback", () => {
    expect(dueSlots([daily()], SLOT + MINUTE + 1, { lookbackMs: MINUTE }).due).toEqual([]);
  });

  it("fires a slot at exactly enabledAt", () => {
    const due = dueSlots([daily({ enabledAt: SLOT })], SLOT, { lookbackMs: MINUTE }).due;
    expect(due.map((d) => d.slot)).toEqual([SLOT]);
  });

  it("skips a slot from before the schedule was enabled", () => {
    expect(
      dueSlots([daily({ enabledAt: SLOT + 1 })], SLOT + 1, { lookbackMs: MINUTE }).due,
    ).toEqual([]);
  });

  it("reads the slot in the schedule's zone", () => {
    // 09:00 in Berlin is 08:00 UTC in winter.
    const berlin = daily({ zone: "Europe/Berlin" });
    expect(dueSlots([berlin], SLOT - 60 * MINUTE, { lookbackMs: MINUTE }).due).toHaveLength(1);
    expect(dueSlots([berlin], SLOT, { lookbackMs: MINUTE }).due).toEqual([]);
  });

  it("reports an invalid cron and still runs the other schedules", () => {
    const out = dueSlots([daily({ name: "bad", cron: "61 * * * *" }), daily()], SLOT, {
      lookbackMs: MINUTE,
    });
    expect(out.due.map((d) => d.name)).toEqual(["digest"]);
    expect(out.invalid.map((i) => [i.name, i.failure.kind])).toEqual([["bad", "out_of_range"]]);
  });

  it("reports a zone that is not an IANA zone as bad_zone", () => {
    const out = dueSlots([daily({ name: "offset", zone: "+01:00" })], SLOT, { lookbackMs: MINUTE });
    expect(out.due).toEqual([]);
    expect(out.invalid.map((i) => [i.name, i.failure.kind])).toEqual([["offset", "bad_zone"]]);
  });

  it("throws an InvariantError for a non-finite nowMs even with no schedule to compute", () => {
    expect(() => dueSlots([], Number.NaN, { lookbackMs: MINUTE })).toThrow(InvariantError);
    expect(() => dueSlots([], Number.NaN, { lookbackMs: MINUTE })).toThrow(/nowMs/);
  });

  it("throws an InvariantError for a negative lookback even when every schedule is invalid", () => {
    const invalidOnly = [daily({ cron: "nope" })];
    expect(() => dueSlots(invalidOnly, SLOT, { lookbackMs: -1 })).toThrow(InvariantError);
    expect(() => dueSlots(invalidOnly, SLOT, { lookbackMs: -1 })).toThrow(/lookbackMs/);
  });
});
