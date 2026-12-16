import { locatorOptionsFor, parsePoint } from "@keel-kit/drive";
import { type Command, driveRoots, many, opt, readMachineConfig } from "@keel-kit/drive/node";
import { ok } from "@keel-kit/result";
import { type Answer, ensureSoftwareKeyboardPref, fail, listDevices, pickAxe } from "./core.ts";
import { SimDriver } from "./driver.ts";
import { systemExec } from "./owner.ts";

export * from "./core.ts";
export { type CopySpec, SimDriver, type SimOptions } from "./driver.ts";
export { type DeviceRequest, simStopper } from "./owner.ts";
export { isPageTarget, type ProxyTarget, Rdp, type RdpTransport } from "./rdp.ts";

async function axePath(env: Record<string, string>) {
  const candidates = [];
  for (const path of new Set([env["AXE_PATH"], "axe"]))
    if (path) {
      const r = await systemExec(path, ["--version"]);
      if (!r.code) candidates.push({ path, version: r.stdout + r.stderr });
    }
  return pickAxe(candidates);
}
export async function driveCommand(
  c: Command,
  env: Record<string, string>,
): Promise<Answer<unknown>> {
  if (c.verb !== "doctor") return fail("USAGE", "Use sim start or doctor sim");
  const devices = await listDevices(systemExec);
  if (!devices.ok) return devices;
  const axe = await systemExec(await axePath(env), ["--version"]);
  if (axe.code || (await systemExec("python3", ["-I", "-c", "import plistlib"])).code)
    return fail("TOOL_MISSING", "Install axe and Python 3");
  const ps = await systemExec("ps", ["-axo", "command="]);
  const keyboard = c.flags["fix"] ? await ensureSoftwareKeyboardPref(systemExec) : undefined;
  return ok({
    devices: devices.value.map((d) => ({
      name: d.name,
      runtime: d.runtime,
      state: d.state,
      held: ps.stdout.includes("hold sim " + d.udid),
    })),
    axe: axe.stdout.trim(),
    keyboard,
  });
}
export async function startSim(
  c: Command,
  env: Record<string, string>,
  scratch: string,
): Promise<Answer<SimDriver>> {
  const { paths, stateDir } = driveRoots(env);
  const config = readMachineConfig(paths);
  if (!config.ok) return config;
  const name = opt(c, "device") ?? config.value.simulator?.name,
    runtime = opt(c, "runtime") ?? config.value.simulator?.runtime;
  const url = opt(c, "url"),
    bundle = opt(c, "app"),
    mark = opt(c, "calibrate-at");
  const pt = mark ? parsePoint(mark, locatorOptionsFor("ios-sim")) : undefined;
  if (pt && !pt.ok) return pt;
  if (c.args.length !== 1 || (!bundle && many(c, "arg").length))
    return fail("USAGE", "sim start [--url URL | --app BUNDLE]");
  return SimDriver.start({
    scratch,
    stateDir,
    axe: await axePath(env),
    device: { ...(name ? { name } : {}), ...(runtime ? { runtime } : {}) },
    ...(url ? { url } : {}),
    ...(bundle ? { app: { bundle, args: many(c, "arg") } } : {}),
    ...(pt ? { calibrateAt: pt.value } : {}),
  });
}
