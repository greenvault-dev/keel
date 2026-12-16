import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { systemClock } from "@keel-kit/base";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { describeDriverConformance } from "@keel-kit/drive/testing";
import type { Exec } from "@keel-kit/proc";
import { claimLease, releaseLease } from "@keel-kit/proc/lease";
import { fakeExec } from "@keel-kit/proc/testing/exec";
import { afterEach, expect, it } from "vitest";
import {
  buildRunner,
  classifyDevicectl,
  classifyRunnerLine,
  guiLauncher,
  harnessRun,
  IosDeviceDriver,
  listDevices,
  resolveDevice,
  tunnelAddress,
} from "../src/index.ts";
import { FakeGuiLauncher } from "../src/testing/gui-launcher.ts";
import { FakeRunner } from "../src/testing/runner.ts";
import { describeGuiLauncherConformance, describeRunnerConformance } from "../src/testing.ts";

const captureExec: Exec = async (cmd, args) => {
  expect(cmd).toBe("xcrun");
  expect(args.slice(0, 6)).toEqual([
    "devicectl",
    "device",
    "capture",
    "screenshot",
    "--device",
    "synthetic",
  ]);
  writeFileSync(args[7] ?? "", "png", { flag: "wx" });
  return { code: 0, stdout: "", stderr: "" };
};
const device = (udid: string, reality = "physical") => ({
  hardwareProperties: { udid, reality, deviceType: "iPhone" },
  connectionProperties: {
    pairingState: "paired",
    transportType: "wired",
    tunnelIPAddress: "::1",
  },
});
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
async function fixture(external = false) {
  const scratch = mkdtempSync(join(tmpdir(), "fixture-"));
  dirs.push(scratch);
  const r = await claimLease({
    device: "synthetic",
    holder: "fixture",
    ownerPid: process.pid,
    stateDir: scratch,
    minutes: 1,
    clock: systemClock(),
    reason: "test",
    external,
  });
  if (!r.ok) throw r.error;
  return {
    owner: "detached" as const,
    lease: r.value,
    stateDir: scratch,
    scratch,
    runner: new FakeRunner(),
    exec: captureExec,
  };
}
describeDriverConformance(async () => {
  const options = await fixture();
  const r = await IosDeviceDriver.start(options);
  if (!r.ok) throw r.error;
  return {
    driver: r.value,
    scratch: options.scratch,
    unmet: { kind: "text", text: "absent" },
    met: { kind: "keyboard", up: false },
  };
}, vitestApi);
describeRunnerConformance(async () => {
  const o = await fixture();
  return {
    runner: o.runner,
    start: { ...o, udid: o.lease.device, timeoutMs: 100 },
    events: o.runner.events,
    setReady() {
      o.runner.adopted = true;
    },
  };
}, vitestApi);
it("refuses fabricated, external and released leases before any input", async () => {
  const o = await fixture(),
    other = await fixture(true);
  expect(await IosDeviceDriver.start({ ...o, lease: { ...o.lease, startedAt: 0 } })).toMatchObject({
    error: { needsOwner: "consent-required" },
  });
  expect(await IosDeviceDriver.start(other)).toMatchObject({ error: { kind: "RUNNER_SHARED" } });
  expect(other.runner.events).toEqual([]);
  const r = await IosDeviceDriver.start(o);
  if (!r.ok) throw r.error;
  await releaseLease(o.lease, o.stateDir);
  expect(await r.value.key("Home")).toMatchObject({ error: { needsOwner: "consent-required" } });
  expect(o.runner.events).toEqual(["start"]);
  await r.value.close();
});
it("filters simulators, resolves exactly one and never caches the tunnel", async () => {
  const exec = fakeExec();
  for (const count of [0, 1, 2]) {
    const devices = [
      device("sim", "simulator"),
      ...Array.from({ length: count }, (_, i) => device(String(i))),
    ];
    exec.set("xcrun devicectl --json-output - list devices", {
      stdout: JSON.stringify({ result: { devices } }),
    });
    const r = await listDevices(exec);
    if (!r.ok) throw r.error;
    expect(r.value).toHaveLength(count);
    expect(resolveDevice(r.value).ok).toBe(count === 1);
    expect(resolveDevice(r.value, { alias: "unit" }, { unit: "0" }).ok).toBe(count > 0);
  }
  const key = "xcrun devicectl --json-output - device info details --device synthetic";
  exec.set(key, { stdout: JSON.stringify({ result: device("synthetic") }) });
  expect(await tunnelAddress(exec, "synthetic")).toMatchObject({ value: "::1" });
  exec.set(key, { stdout: JSON.stringify({ result: device("other") }) });
  expect(await tunnelAddress(exec, "synthetic")).toMatchObject({
    error: { kind: "TUNNEL_UNAVAILABLE" },
  });
});
it("recognizes Xcode 27 owner prompts and stops the build on the first signing failure", async () => {
  for (const [line, reason] of [
    ["Enter passcode", "automation-passcode"],
    ["Timed out enabling automation mode", "automation-passcode"],
    ["Trust this computer", "trust-prompt"],
    ["device is locked", "device-locked"],
    ["Developer Mode disabled", "developer-mode-off"],
  ] as const)
    expect(classifyRunnerLine(line)).toEqual({ needsOwner: reason });
  const gui = new FakeGuiLauncher();
  gui.lines = ["errSecInternalComponent", "ServerURLHere->"];
  const r = await buildRunner(
    { project: "sample", derivedData: "build" },
    fakeExec({ "xcrun --find xcodebuild": {} }),
    gui,
  );
  expect(r).toMatchObject({ error: { needsOwner: "signing-needs-desktop" } });
});
it("validates harness scripts before launching and passes the canonical text", async () => {
  const o = await fixture(),
    gui = new FakeGuiLauncher(),
    opts = { ...o, dir: o.scratch, team: "fixture", bundlePrefix: "test.invalid", name: "test" };
  await harnessRun({ ...opts, script: "unknown" }, gui);
  expect(gui.calls).toHaveLength(0);
  const products = join(o.scratch, "build", "Build", "Products");
  mkdirSync(products, { recursive: true });
  writeFileSync(join(products, "Measure_iphoneos.xctestrun"), "fixture");
  gui.lines = ["  MLOG 10.1 script done\r"];
  const out = join(o.scratch, "test.run", "attachments");
  const original = gui.run.bind(gui);
  gui.run = async (cmd, args, options) => {
    if (args.includes("attachments")) {
      mkdirSync(out);
      writeFileSync(join(out, "run.mp4"), "fixture");
    }
    return original(cmd, args, options);
  };
  const complete = await harnessRun({ ...opts, script: "  home  " }, gui);
  expect(complete.ok && complete.value.some((a) => a.kind === "recording")).toBe(true);
  expect(gui.calls.filter((c) => c.cmd === "plutil").map((c) => c.args[3])).toEqual([
    "screenRecording",
    "keepAlways",
    "keepAlways",
  ]);
  expect(gui.calls.find((c) => c.cmd === "xcodebuild")?.options.env?.["TEST_RUNNER_MSCRIPT"]).toBe(
    "home",
  );
});

it("distinguishes device capture support from installed tool support", () => {
  expect(
    classifyDevicectl({
      code: 1,
      stdout: "",
      stderr: "CoreDeviceError 1001: This device does not support Capture Screenshot",
    }),
  ).toMatchObject({ kind: "UNSUPPORTED" });
  expect(classifyDevicectl({ code: 124, stdout: "", stderr: "" })).toMatchObject({
    needsOwner: "unknown-device-prompt",
  });
});

it("reports dropped characters rather than retrying input", async () => {
  const o = await fixture();
  o.runner.readBack = "ab";
  const result = await IosDeviceDriver.start(o);
  if (!result.ok) throw result.error;
  expect(await result.value.type("abc", { replace: true })).toMatchObject({
    error: { kind: "TYPE_MISMATCH" },
  });
  await result.value.close();
});

describeGuiLauncherConformance(
  () => {
    const gui = new FakeGuiLauncher();
    gui.lines = ["first", "second"];
    return gui;
  },
  vitestApi,
  { label: "fixture launcher" },
);
describeGuiLauncherConformance(
  () => guiLauncher(fakeExec({ "launchctl managername": { stdout: "Aqua" } }), {}),
  vitestApi,
  { label: "bounded launcher" },
);
