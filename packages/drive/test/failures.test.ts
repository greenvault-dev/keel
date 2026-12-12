import { describe, expect, it } from "vitest";
import {
  checkPoint,
  checkTimeout,
  DEFAULT_TIMEOUT_MS,
  type DriveErrorCode,
  DriveFailures,
  EXIT,
  exitOf,
  exitOfFailure,
  NEEDS_OWNER_REASONS,
  needsOwnerFailure,
  unsupported,
} from "../src/index.ts";

const EXPECTED: Record<DriveErrorCode, number> = {
  USAGE: 2,
  TOOL_MISSING: 3,
  BROWSER_MISSING: 3,
  CHANNEL_MISSING: 3,
  LAUNCH_FAILED: 1,
  ATTACH_FAILED: 4,
  DISPLAY_UNAVAILABLE: 3,
  PROFILE_LOCKED: 6,
  SERVER_NOT_UP: 5,
  SERVER_EXITED: 1,
  WAIT_TIMEOUT: 5,
  TARGET_NOT_FOUND: 1,
  TARGET_COVERED: 1,
  TAP_MISSED: 1,
  TYPE_MISMATCH: 1,
  KEYBOARD_NOT_UP: 1,
  DEVICE_NOT_FOUND: 3,
  DEVICE_UNREACHABLE: 4,
  TUNNEL_UNAVAILABLE: 4,
  RUNNER_NOT_READY: 4,
  RUNNER_SHARED: 6,
  LEASE_HELD: 6,
  UNSUPPORTED: 7,
  NEEDS_OWNER: 10,
  TEARDOWN_INCOMPLETE: 1,
};

describe("exit codes", () => {
  it("the closed set is exactly the designed codes", () => {
    expect(DriveFailures.kinds.toSorted()).toEqual(Object.keys(EXPECTED).toSorted());
  });

  for (const kind of DriveFailures.kinds) {
    it(`${kind} exits ${EXPECTED[kind]}`, () => expect(exitOf(kind)).toBe(EXPECTED[kind]));
  }

  it("8 and 9 stay free", () => {
    expect(Object.values(EXIT)).not.toContain(8);
    expect(Object.values(EXIT)).not.toContain(9);
  });

  it("any failure that names an owner reason exits 10", () => {
    for (const reason of NEEDS_OWNER_REASONS) {
      expect(exitOfFailure(needsOwnerFailure(reason, "stopped", "ask the owner"))).toBe(10);
      const lease = DriveFailures.make("LEASE_HELD", "held", {
        hint: "claim it",
        needsOwner: reason,
      });
      expect(exitOfFailure(lease)).toBe(10);
    }
    expect(exitOfFailure(DriveFailures.make("LEASE_HELD", "held", { hint: "claim it" }))).toBe(6);
  });
});

describe("failures", () => {
  it("a hint is required on the wire", () => {
    const wire = { kind: "USAGE", message: "bad", hint: "" };
    expect(DriveFailures.schema.safeParse(wire).success).toBe(false);
    expect(DriveFailures.schema.safeParse({ ...wire, hint: "fix it" }).success).toBe(true);
  });

  it("an unknown owner reason is refused on the wire", () => {
    const wire = { kind: "NEEDS_OWNER", message: "m", hint: "h", needsOwner: "coffee" };
    expect(DriveFailures.schema.safeParse(wire).success).toBe(false);
  });

  it("unsupported names the verb and what the target supports", () => {
    const r = unsupported("tap", { kind: "android", capabilities: new Set(["open", "key"]) });
    expect(r.ok ? undefined : [r.error.kind, r.error.message, r.error.hint]).toEqual([
      "UNSUPPORTED",
      "tap is not supported on android",
      "android supports: open, key",
    ]);
  });

  it("checkPoint refuses a unit the target lacks", () => {
    expect(checkPoint("web", { unit: "css", x: 1, y: 1 })).toBeUndefined();
    expect(checkPoint("web", { unit: "pt", x: 1, y: 1 })?.kind).toBe("USAGE");
    expect(checkPoint("ios-sim", { unit: "pt", x: 1, y: 1 })).toBeUndefined();
  });

  it("checkTimeout takes 0 and up, and refuses the rest as USAGE", () => {
    expect([0, 1, 10_000].map(checkTimeout)).toEqual([undefined, undefined, undefined]);
    for (const ms of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(checkTimeout(ms)?.kind, String(ms)).toBe("USAGE");
    }
  });

  it("default timeouts are the stated ones", () => {
    expect(DEFAULT_TIMEOUT_MS).toEqual({
      web: 10_000,
      "ios-sim": 10_000,
      "ios-device": 15_000,
      android: 15_000,
      server: 60_000,
      runner: 120_000,
    });
  });

  it("make takes exactly the payload", () => {
    // @ts-expect-error a hint is required
    DriveFailures.make("USAGE", "no hint", {});
    // @ts-expect-error not an owner reason
    DriveFailures.make("NEEDS_OWNER", "m", { hint: "h", needsOwner: "coffee" });
    // @ts-expect-error not a designed code
    exitOf("usage");
    expect(true).toBe(true);
  });
});
