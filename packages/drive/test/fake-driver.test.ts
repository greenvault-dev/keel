import { fakeClock } from "@keel-kit/base/testing/clock";
import { InvariantError } from "@keel-kit/result";
import { describe, expect, it } from "vitest";
import { DriveFailures } from "../src/index.ts";
import { FakeDriver } from "../src/testing/driver.ts";
import { fakeSubject } from "./support/screens.ts";

describe("FakeDriver", () => {
  it("moves between scripted screens on taps and on time", async () => {
    const { driver, pass } = fakeSubject();
    const tap = await driver.tap({ by: "role", role: "button", name: "Continue" });
    expect(tap).toEqual({
      ok: true,
      value: {
        at: { unit: "css", x: 60, y: 80 },
        landing: "verified",
        target: 'button "Continue"',
      },
    });
    expect(driver.screen.name).toBe("loading");
    const waited = driver.wait({ kind: "text", text: "Welcome" }, { timeoutMs: 1_000 });
    await pass?.(500);
    expect(await waited).toEqual({ ok: true, value: { elapsedMs: 300 } });
    expect((await driver.state()).url).toBe("https://app.example/home");
  });

  it("ends a wait at once with NEEDS_OWNER when an owner screen comes up", async () => {
    const clock = fakeClock();
    const driver = new FakeDriver({
      clock,
      scratch: "/s",
      screens: [
        { name: "start", tree: { role: "main" }, after: { ms: 200, to: "locked" } },
        { name: "locked", tree: { role: "main" }, needsOwner: "device-locked" },
      ],
      pollMs: 50,
    });
    const waited = driver.wait({ kind: "text", text: "never" }, { timeoutMs: 10_000 });
    await clock.advance(250);
    const r = await waited;
    expect(r.ok ? "ok" : [r.error.kind, r.error.needsOwner]).toEqual([
      "NEEDS_OWNER",
      "device-locked",
    ]);
    const tap = await driver.tap({ by: "id", id: "x" });
    expect(tap.ok ? "ok" : tap.error.kind).toBe("NEEDS_OWNER");
  });

  it("refuses a point in a unit the target lacks for type and scroll", async () => {
    const { driver } = fakeSubject();
    const into = { by: "point", at: { unit: "pt", x: 20, y: 20 } } as const;
    const typed = await driver.type("x", { into });
    const scrolled = await driver.scroll({ into });
    expect([typed, scrolled].map((r) => (r.ok ? "ok" : r.error.kind))).toEqual(["USAGE", "USAGE"]);
  });

  it("refuses a negative or non-finite timeout as USAGE, without throwing", async () => {
    const { driver } = fakeSubject();
    for (const timeoutMs of [-1, Number.NaN]) {
      const r = await driver.wait({ kind: "text", text: "x" }, { timeoutMs });
      expect(r.ok ? "ok" : r.error.kind, String(timeoutMs)).toBe("USAGE");
    }
  });

  it("types into the focused field and reports the value", async () => {
    const { driver } = fakeSubject();
    await driver.type("a@", { into: { by: "label", label: "Email" } });
    expect(await driver.type("example.com")).toEqual({
      ok: true,
      value: { value: "a@example.com" },
    });
    expect(await driver.type("new", { replace: true })).toEqual({
      ok: true,
      value: { value: "new" },
    });
    const tree = await driver.tree();
    expect(tree.ok ? tree.value.children?.[0]?.value : undefined).toBe("new");
  });

  it("refuses keys typing without a keyboard, hidden and covered targets", async () => {
    const { driver } = fakeSubject();
    const keys = await driver.type("x", { into: { by: "id", id: "email" }, via: "keys" });
    expect(keys.ok ? "ok" : keys.error.kind).toBe("KEYBOARD_NOT_UP");
    const hiddenTap = await driver.tap({ by: "id", id: "banner" });
    expect(hiddenTap.ok ? "ok" : hiddenTap.error.kind).toBe("TARGET_NOT_FOUND");
    const covered = await driver.tap({ by: "text", text: "Help", exact: true });
    expect(covered.ok ? "ok" : covered.error.kind).toBe("TARGET_COVERED");
  });

  it("measures locators and expectations in order", async () => {
    const { driver } = fakeSubject();
    const r = await driver.measure(
      [
        { by: "id", id: "continue" },
        { by: "id", id: "nope" },
      ],
      {
        expect: [{ kind: "keyboard", up: false }],
      },
    );
    expect(r).toEqual({
      ok: true,
      value: [
        {
          of: "locator",
          at: { by: "id", id: "continue" },
          found: true,
          visible: true,
          rect: { unit: "css", x: 10, y: 60, width: 100, height: 40 },
          text: "Continue",
        },
        { of: "locator", at: { by: "id", id: "nope" }, found: false },
        { of: "expect", condition: { kind: "keyboard", up: false }, met: true, last: "down" },
      ],
    });
  });

  it("keeps a redacted request ledger and waits for the network to go quiet", async () => {
    const { driver, pass } = fakeSubject();
    const first = await driver.requests();
    expect(first.ok ? first.value : []).toEqual([
      {
        mark: 1,
        method: "GET",
        url: "https://app.example/api/session",
        startedAt: 1_000,
        status: 200,
      },
    ]);
    const quiet = driver.wait({ kind: "quiet", quietMs: 100 });
    await pass?.(200);
    expect(await quiet).toEqual({ ok: true, value: { elapsedMs: 150 } });
    const after = await driver.requests();
    expect(after.ok ? after.value[0]?.endedAt : undefined).toBe(1_020);
  });

  it("filters logs by mark and level", async () => {
    const { driver } = fakeSubject();
    await driver.key("Enter");
    const all = await driver.logs();
    expect(all.ok ? all.value.map((l) => [l.mark, l.level, l.text]) : []).toEqual([
      [1, "info", "page ready"],
      [2, "error", "slow response"],
    ]);
    const errors = await driver.logs({ level: "warn" });
    expect(errors.ok ? errors.value.map((l) => l.mark) : []).toEqual([2]);
    const since = await driver.logs({ sinceMark: 1 });
    expect(since.ok ? since.value.map((l) => l.mark) : []).toEqual([2]);
  });

  it("names the page and the recent errors when a wait times out", async () => {
    const { driver, pass } = fakeSubject();
    await driver.key("Enter");
    const p = driver.wait({ kind: "visible", at: { by: "id", id: "never" } }, { timeoutMs: 100 });
    await pass?.(150);
    const r = await p;
    expect(r.ok ? undefined : [r.error.message, r.error.details?.tail]).toEqual([
      'wait for visible=id=never timed out after 100 ms (timeout 100 ms); last value: not found; title "Loading" at https://app.example/loading',
      ["slow response"],
    ]);
  });

  it("hands out shots and traces inside scratch, in order", async () => {
    const { driver } = fakeSubject();
    await driver.shot();
    await driver.trace("start");
    const t = await driver.trace("stop");
    expect(t.ok ? t.value?.path : undefined).toBe("/scratch/session-1/trace-1.zip");
    expect(driver.artifacts.map((a) => a.path)).toEqual([
      "/scratch/session-1/shot-1.png",
      "/scratch/session-1/trace-1.zip",
    ]);
    const again = await driver.trace("stop");
    expect(again.ok ? "ok" : again.error.kind).toBe("USAGE");
  });

  it("numbers unnamed shots on their own and keeps a name's extension", async () => {
    const { driver } = fakeSubject();
    for (const name of ["after-login.png", undefined, "shot-2", undefined]) await driver.shot(name);
    expect(driver.artifacts.map((a) => a.path)).toEqual([
      "/scratch/session-1/after-login.png",
      "/scratch/session-1/shot-1.png",
      "/scratch/session-1/shot-2.png",
      "/scratch/session-1/shot-3.png",
    ]);
  });

  it("refuses a name that would overwrite an earlier shot, unnamed or named, in any case", async () => {
    const { driver } = fakeSubject();
    const unnamed = await driver.shot();
    expect(unnamed.ok ? unnamed.value.path : undefined).toBe("/scratch/session-1/shot-1.png");
    await driver.shot("after-login");
    for (const name of ["shot-1", "Shot-1.png", "after-login", "AFTER-LOGIN.PNG"]) {
      const r = await driver.shot(name);
      expect(r.ok ? r.value.path : r.error.kind, name).toBe("USAGE");
    }
    expect(driver.artifacts.map((a) => a.path)).toEqual([
      "/scratch/session-1/shot-1.png",
      "/scratch/session-1/after-login.png",
    ]);
  });

  it("returns a scripted failure once, and records every call", async () => {
    const { driver } = fakeSubject();
    const owner = DriveFailures.make("NEEDS_OWNER", "locked", {
      hint: "unlock",
      needsOwner: "device-locked",
    });
    driver.failNext("open", owner);
    expect(await driver.open({ app: "com.example.app" })).toEqual({ ok: false, error: owner });
    expect(await driver.open({ app: "com.example.app" })).toEqual({
      ok: true,
      value: { pid: 1000 },
    });
    expect(driver.calls.map((c) => c.verb)).toEqual(["open", "open"]);
  });

  it("refuses a script that names a missing screen", () => {
    const screens = [{ name: "a", tree: { role: "main" }, taps: { x: "b" } }];
    expect(() => new FakeDriver({ clock: fakeClock(), scratch: "/s", screens })).toThrow(
      InvariantError,
    );
  });
});
