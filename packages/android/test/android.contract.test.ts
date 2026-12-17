import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { systemClock } from "@keel-kit/base";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { describeDriverConformance } from "@keel-kit/drive/testing";
import { claimLease, releaseLease } from "@keel-kit/proc/lease";
import { describeStopperConformance } from "@keel-kit/proc/testing";
import { fakeExec } from "@keel-kit/proc/testing/exec";
import { afterEach, expect, it } from "vitest";
import {
  AndroidDriver,
  androidStopper,
  appendToList,
  classifyInstall,
  listDevices,
  resolveDevice,
} from "../src/index.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const first = "100.100 1 1 I App: token=synthetic-secret";
const second = "100.105 2 2 W App: synthetic ready";
const logs = "adb -s synthetic logcat -t 500 -v epoch";
const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
async function fixture(external = false) {
  const scratch = mkdtempSync(join(tmpdir(), "android-"));
  dirs.push(scratch);
  const exec = fakeExec({
    "adb devices -l": {
      stdout: "List of devices attached\nsynthetic device model:Fixture\nother unauthorized",
    },
    "adb -s synthetic get-state": { stdout: "device\n" },
    "adb -s synthetic shell dumpsys activity activities": {
      stdout: "topResumedActivity=ActivityRecord{ u0 example.app/.Main}",
    },
    "adb -s synthetic shell screencap -p | base64": { stdout: png },
    [logs]: { stdout: first + "\n" + second },
  });
  const result = await claimLease({
    device: "synthetic",
    holder: "unit",
    reason: "test",
    minutes: 1,
    clock: systemClock(),
    ownerPid: process.pid,
    stateDir: scratch,
    external,
  });
  if (!result.ok) throw result.error;
  return { lease: result.value, stateDir: scratch, scratch, exec };
}
async function start(session?: string) {
  const o = await fixture();
  const r = await AndroidDriver.start({ ...o, ...(session ? { session } : {}) });
  if (!r.ok) throw r.error;
  return { ...o, driver: r.value };
}
describeDriverConformance(async () => {
  const { driver, scratch } = await start();
  return {
    driver,
    scratch,
    met: { kind: "frontmost", app: "example.app" },
    unmet: { kind: "frontmost", app: "example.absent" },
  };
}, vitestApi);
describeStopperConformance(() => {
  let index = 0;
  return {
    stopper: androidStopper,
    absentId: "missing",
    async start() {
      const id = "session-" + String(++index);
      await start(id);
      return id;
    },
  };
}, vitestApi);

it("distinguishes no devices, trust prompts, ambiguous selection and offline wireless devices", async () => {
  const exec = fakeExec({ "adb devices -l": { stdout: "List of devices attached\n" } });
  expect(await listDevices(exec)).toEqual({ ok: true, value: [] });
  expect(resolveDevice([])).toMatchObject({ error: { kind: "DEVICE_NOT_FOUND" } });
  exec.set("adb devices -l", { stdout: "test unauthorized" });
  expect(await listDevices(exec)).toMatchObject({ error: { needsOwner: "trust-prompt" } });
  exec.set("adb devices -l", { stdout: "one device model:Fixture\r\nwireless:1234 offline\n" });
  const r = await listDevices(exec);
  if (!r.ok) throw r.error;
  expect(resolveDevice(r.value)).toMatchObject({ error: { kind: "USAGE" } });
  expect(resolveDevice(r.value, { alias: "demo" }, { demo: "one" })).toMatchObject({
    value: { model: "Fixture", network: false },
  });
  expect(resolveDevice(r.value, { serial: "wireless:1234" })).toMatchObject({
    error: { kind: "DEVICE_UNREACHABLE", hint: expect.stringContaining("adb connect") },
  });
});

it("refuses a stale, foreign or external lease before discovery and rechecks every operation", async () => {
  const o = await fixture();
  for (const lease of [
    { ...o.lease, startedAt: 0 },
    { ...o.lease, holder: "other" },
    { ...o.lease, ownerPid: 1 },
  ]) {
    expect(await AndroidDriver.start({ ...o, lease })).toMatchObject({
      error: { needsOwner: "consent-required" },
    });
  }
  expect(o.exec.calls).toHaveLength(0);
  const external = await fixture(true);
  expect(await AndroidDriver.start(external)).toMatchObject({ error: { kind: "RUNNER_SHARED" } });
  expect(external.exec.calls).toHaveLength(0);
  const { driver, exec, lease, stateDir } = await start();
  await releaseLease(lease, stateDir);
  expect(await driver.shell(["id"])).toMatchObject({ error: { needsOwner: "consent-required" } });
  expect(exec.calls).toHaveLength(2);
  await driver.close();
});

it("only retries incompatible signatures with explicit data-loss consent and an APK-derived package", async () => {
  expect(classifyInstall("Success")).toBeUndefined();
  expect(classifyInstall("Failure [INSTALL_FAILED_USER_RESTRICTED]")).toMatchObject({
    needsOwner: "consent-required",
  });
  const { driver, exec } = await start();
  const apk = resolve("demo.apk");
  const install = "adb -s synthetic install -r " + apk;
  exec.set(install, { code: 1, stderr: "Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE]" });
  expect(await driver.install(apk)).toMatchObject({
    error: { hint: expect.stringContaining("--reinstall") },
  });
  expect(exec.calls).toHaveLength(3);
  exec.set("apkanalyzer manifest application-id " + apk, { stdout: "example.app\n" });
  exec.set("adb -s synthetic uninstall example.app", () => {
    exec.set(install, { stdout: "Success\n" });
    return { stdout: "Success\n" };
  });
  expect((await driver.install(apk, { reinstall: true })).ok).toBe(true);
  await driver.close();
});

it("reports grants for the active user only, even after a silent refusal", async () => {
  const { driver, exec } = await start();
  exec.set("adb -s synthetic shell am get-current-user", { stdout: "0" });
  for (const p of ["example.ONE", "example.TWO"])
    exec.set("adb -s synthetic shell pm grant --user 0 example.app " + p, {});
  exec.set("adb -s synthetic shell dumpsys package example.app", {
    stdout:
      " User 0: installed=true\n  example.ONE: granted=true, flags=[]\n User 1:\n  example.TWO: granted=true",
  });
  expect(await driver.grant("example.app", ["example.ONE", "example.TWO"])).toEqual({
    ok: true,
    value: { granted: ["example.ONE"], refused: ["example.TWO"] },
  });
  await driver.close();
});
it("quotes remote argv, redacts output and preserves the shell exit code", async () => {
  const { driver, exec } = await start();
  exec.set("adb -s synthetic shell echo 'one; two'", {
    stdout: "synthetic",
    code: 3,
    stderr: "Bearer abcdefghijkl",
  });
  expect(await driver.shell(["echo", "one; two"])).toEqual({
    ok: true,
    value: { code: 3, out: "[redacted]\n[redacted]" },
  });
  await driver.close();
});
it("filters an overlapping logcat window by mark and severity without replaying lines", async () => {
  const { driver, exec } = await start();
  const before = await driver.logs();
  expect(JSON.stringify(before)).not.toContain("synthetic");
  exec.set(logs, { stdout: second + "\n" + second + "\n101.100 1 1 D App: later" });
  expect(await driver.logs({ sinceMark: 2, level: "warn" })).toMatchObject({
    value: [{ mark: 3, level: "warn" }],
  });
  expect((await driver.state()).marks.logs).toBe(4);
  await driver.close();
});
it.each([
  ["", "a", ":", "a"],
  ["null\n", "a", ":", "a"],
  ["b:a", "a", ":", "b:a"],
  ["aa:b", "a", ":", "aa:b:a"],
  ["a,b", "c", ",", "a,b,c"],
])("appends to %s by whole entry", (old, value, sep, next) => {
  expect(appendToList(old, value, sep)).toBe(next);
});

it("starts the exact launcher component and preserves existing settings", async () => {
  const { driver, exec } = await start();
  exec.set(
    "adb -s synthetic shell cmd package resolve-activity --brief -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -p example.app",
    { stdout: "priority=0\nexample.app/.Main\n" },
  );
  exec.set("adb -s synthetic shell am start -W -n example.app/.Main", { stdout: "Status: ok\n" });
  expect((await driver.open({ app: "example.app" })).ok).toBe(true);
  exec.set("adb -s synthetic shell settings get secure items", { stdout: "one:two\n" });
  expect(await driver.settingsAppend("secure", "items", "two")).toMatchObject({
    value: { changed: false },
  });
  exec.set("adb -s synthetic shell settings put secure items one:two:three", {});
  expect(await driver.settingsAppend("secure", "items", "three")).toMatchObject({
    value: { changed: true },
  });
  await driver.close();
});
