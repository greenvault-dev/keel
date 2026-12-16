import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { describeDriverConformance } from "@keel-kit/drive/testing";
import type { Exec } from "@keel-kit/proc";
import { expect, it } from "vitest";
import {
  calibrationFrom,
  inspectorSocket,
  keyboardUp,
  pickDevice,
  planKeys,
  SimDriver,
  tapVerdict,
  toScreen,
} from "../src/index.ts";
import { FakeRdp } from "../src/testing/rdp.ts";
import { describeRdpConformance } from "../src/testing.ts";

describeRdpConformance(() => new FakeRdp(), vitestApi);
function setup(initial = "Booted") {
  const scratch = mkdtempSync(join(tmpdir(), "driver-"));
  let state = initial;
  const calls: string[] = [];
  const exec: Exec = async (_cmd, args) => {
    const op = args[1] ?? "";
    calls.push(op);
    let stdout = "";
    if (op === "list")
      stdout = JSON.stringify({
        devices: { "iOS-26-5": [{ name: "Pro", udid: "example", state }] },
      });
    if (op === "boot") state = "Booted";
    if (op === "shutdown") state = "Shutdown";
    if (op === "io") writeFileSync(args.at(-1) ?? "", "png");
    if (args[0] === "describe-ui")
      stdout = JSON.stringify([{ role: "Application", AXLabel: "Example" }]);
    return { code: 0, stdout, stderr: "" };
  };
  const start = async () => {
    const r = await SimDriver.start({ scratch, stateDir: scratch, exec });
    if (!r.ok) throw new Error(r.error.message);
    return r.value;
  };
  return { start, calls, scratch };
}
describeDriverConformance(async () => {
  const f = setup();
  return {
    driver: await f.start(),
    scratch: f.scratch,
    unmet: { kind: "visible", at: { by: "id", id: "missing" } },
    met: { kind: "frontmost", app: "Example" },
  };
}, vitestApi);
it("hands off a managed boot and leaves adopted devices running", async () => {
  for (const state of ["Booted", "Shutdown"]) {
    const f = setup(state);
    const a = await f.start(),
      b = await f.start();
    await a.close();
    expect(f.calls).not.toContain("shutdown");
    await b.close();
    expect(f.calls.filter((x) => x === "shutdown")).toHaveLength(state === "Booted" ? 0 : 1);
  }
});
it("selects by runtime, then model, and matches the socket by launchd PID", () => {
  const old = { name: "Pro", runtime: "26.1", state: "Booted", udid: "old" };
  const next = { ...old, name: "Phone", runtime: "26.10", udid: "new", state: "Shutdown" };
  const best = { ...next, name: "Pro" };
  expect(pickDevice([old, next, best])).toMatchObject({ value: best });
  expect(
    inspectorSocket(
      "launchd_s 3 /tmp/.SimDevice.new/x\nlaunchd_s 9 /b/com.apple.webinspectord_sim.socket\nlaunchd_s 3 /a/com.apple.webinspectord_sim.socket",
      "new",
    ),
  ).toBe("/a/com.apple.webinspectord_sim.socket");
});
it("rejects offscreen keyboards, stale web geometry and misplaced touches", () => {
  const screen = { width: 400, height: 800 };
  const layoutFrame = { unit: "pt" as const, x: 0, y: 800, width: 400, height: 200 };
  expect(keyboardUp({ screen, layoutFrame, webContent: false }).up).toBe(false);
  expect(
    keyboardUp({
      screen,
      layoutFrame: { ...layoutFrame, y: 500 },
      webContent: true,
      vvShrank: false,
    }).up,
  ).toBe(false);
  const at = { unit: "pt" as const, x: 100, y: 160 },
    seen = { clientX: 100, clientY: 100 };
  expect(toScreen({ ...at, y: 100, unit: "css" }, calibrationFrom("a", at, seen))).toEqual(at);
  expect(tapVerdict("x", at, { ...seen, matches: true })).toBe("missed");
  for (const [text, keys, key] of [
    ["A", { shift: at, q: at }, "shift"],
    ["7", { more: at, q: at }, "more"],
    ["#", { shift: at, "1": at }, "shift"],
    ["a", { more: at, "#": at }, "more"],
  ] as const) {
    expect(planKeys(text, { frame: layoutFrame, keys, predictions: [] })[0]?.key).toBe(key);
  }
});
