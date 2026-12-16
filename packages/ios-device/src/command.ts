import { cpSync } from "node:fs";
import { join } from "node:path";
import { systemClock } from "@keel-kit/base";
import { DEFAULT_TIMEOUT_MS, type MachineConfig } from "@keel-kit/drive";
import {
  type Command,
  deviceAlias,
  deviceId,
  driveRoots,
  many,
  opt,
  readMachineConfig,
  scratchDir,
} from "@keel-kit/drive/node";
import { CALIBRATION_PAGE_DIR, HARNESS } from "@keel-kit/measure-harness";
import { boundedExec } from "@keel-kit/proc";
import { currentLease, leaseCaller } from "@keel-kit/proc/lease";
import { err, ok } from "@keel-kit/result";
import { buildRunner, guiLauncher, harnessRun, harnessSetup } from "./build.ts";
import {
  type Access,
  type Answer,
  authorize,
  destination,
  fail,
  listDevices,
  ownerFailure,
  resolveDevice,
  tunnelAddress,
} from "./core.ts";
import { DeviceCommands, IosDeviceDriver } from "./driver.ts";
import { wdaRunner } from "./runner.ts";

type Env = Record<string, string>;
interface Caller {
  ownerPid: number;
  holder: string;
}
interface Context extends Access {
  config: MachineConfig;
  alias: string;
}
async function context(c: Command, env: Env, caller: Caller): Promise<Answer<Context>> {
  const { paths, stateDir } = driveRoots(env),
    config = readMachineConfig(paths);
  if (!config.ok) return config;
  const alias = deviceAlias(c, env),
    device = deviceId(config.value, alias);
  const lease = device ? await currentLease(device, stateDir) : undefined;
  if (!alias || !lease) return err(ownerFailure("consent-required"));
  const permit = await authorize({ lease: { ...lease, ...caller }, stateDir });
  return permit.ok ? ok({ alias, config: config.value, stateDir, lease: permit.value }) : permit;
}
async function discover(ctx: Context, exec: ReturnType<typeof boundedExec>) {
  const all = await listDevices(exec);
  return all.ok ? resolveDevice(all.value, { udid: ctx.lease.device }) : all;
}
export async function startPhone(
  c: Command,
  env: Env,
  scratch: string,
  caller: Caller,
): Promise<Answer<IosDeviceDriver>> {
  const ctx = await context(c, env, caller);
  if (!ctx.ok) return ctx;
  const { config } = ctx.value,
    project = config.runner?.project,
    derivedData = config.runner?.derivedData;
  if (!project || !derivedData)
    return fail("USAGE", "Configure runner.project and runner.derivedData");
  const exec = boundedExec({ clock: systemClock(), env });
  const device = await discover(ctx.value, exec);
  if (!device.ok) return device;
  const app = opt(c, "app"),
    args = many(c, "arg");
  return IosDeviceDriver.start({
    ...ctx.value,
    scratch,
    exec,
    owner: "detached",
    runner: wdaRunner({ ...config.runner, project, derivedData, exec, env }),
    timeoutMs: Number(opt(c, "timeout") ?? DEFAULT_TIMEOUT_MS.runner),
    ...(app ? { app: { app, args } } : {}),
  });
}
export async function driveCommand(c: Command, env: Env): Promise<Answer<unknown>> {
  const ctx = await context(c, env, await leaseCaller(env));
  if (!ctx.ok) return ctx;
  const { config, alias, lease } = ctx.value,
    { paths } = driveRoots(env),
    exec = boundedExec({ clock: systemClock(), env });
  const [op, a, b, d] = c.args;
  const gui = guiLauncher(exec, env);
  const team = config.signing?.team,
    bundlePrefix = config.signing?.bundlePrefix;
  const project = config.runner?.project,
    derivedData = config.runner?.derivedData;
  if (c.verb === "phone" && op === "build-runner") {
    if (!project || !derivedData)
      return fail("USAGE", "Configure runner.project and runner.derivedData");
    const built = await buildRunner({ project, derivedData, ...(team ? { team } : {}) }, exec, gui);
    return built.ok ? ok({ built: true }) : built;
  }
  const scratch = scratchDir({ session: opt(c, "as") ?? "phone", paths, env });
  if (!scratch.ok) return scratch;
  const options = { ...ctx.value, scratch: scratch.value, exec };
  if (c.verb === "harness") {
    if (op === "calibrate") {
      const dir = destination(scratch.value, "calibration", "page");
      if (!dir.ok) return dir;
      cpSync(CALIBRATION_PAGE_DIR, dir.value, {
        recursive: true,
        errorOnExist: true,
        force: false,
      });
      return ok({ page: join(dir.value, "index.html") });
    }
    if (!team || !bundlePrefix)
      return fail("USAGE", "Configure signing.team and signing.bundlePrefix");
    const h = {
      team,
      bundlePrefix,
      dir: config.harness?.dir ?? join(paths.cache, HARNESS.cacheDir),
    };
    if (op === "setup") {
      const r = await harnessSetup(h, gui);
      return r.ok ? ok({ built: true }) : r;
    }
    if (op !== "run" || !a || !b || d !== undefined)
      return fail("USAGE", "harness run NAME SCRIPT");
    return harnessRun({ ...options, ...h, name: a, script: b }, gui);
  }
  const device = await discover(ctx.value, exec);
  if (!device.ok) return device;
  if (c.verb === "doctor")
    return ok({
      alias,
      available: true,
      transport: device.value.transport,
      os: device.value.os,
      configured: !!project && !!derivedData,
    });
  const commands = new DeviceCommands(options);
  switch (op) {
    case "runner":
      if (a === "status") {
        const addr = await tunnelAddress(exec, lease.device);
        if (!addr.ok) return addr;
        const runner = wdaRunner({
          ...config.runner,
          project: project ?? "",
          derivedData: derivedData ?? "",
          env,
          exec,
        });
        return ok({ alias, status: await runner.status(addr.value) });
      }
      break;
    case "install":
      if (a && !b) return commands.install(a);
      break;
    case "uninstall":
      if (a && !b) return commands.uninstall(a);
      break;
    case "terminate":
      if (a && !b) return commands.terminate(Number(a));
      break;
    case "launch":
      if (a && !b) return commands.launch({ app: a, args: many(c, "arg") });
      break;
    case "copy-to":
    case "copy-from":
      if (a && b && d && c.args.length === 4) {
        const spec = { bundle: a, source: b, destination: d };
        return op === "copy-to" ? commands.copyTo(spec) : commands.copyFrom(spec);
      }
      break;
    case "record":
      if (a && !d) return commands.record(Number(a), b);
      break;
  }
  return fail("USAGE", "Unknown or incomplete phone command");
}
