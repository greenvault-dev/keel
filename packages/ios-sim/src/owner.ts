import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { systemClock } from "@keel-kit/base";
import type { TeardownReport } from "@keel-kit/drive";
import { acquire } from "@keel-kit/file-lock";
import {
  boundedExec,
  createHolders,
  createStopperRegistry,
  type Exec,
  inProcessOwner,
  nodeTeardownDeps,
  type Stopper,
  spawnGroup,
} from "@keel-kit/proc";
import { ok } from "@keel-kit/result";
import { type Answer, bootPlan, fail, listDevices, pickDevice, type SimDevice } from "./core.ts";
export const systemExec: Exec = boundedExec({
  clock: systemClock(),
  env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin", HOME: process.env["HOME"] ?? "" },
});
function stopper(exec: Exec): Stopper {
  return {
    async stop(id) {
      if ((await exec("xcrun", ["simctl", "shutdown", id])).code && !(await this.isGone(id)))
        throw new Error("Shutdown failed");
    },
    async isGone(id) {
      const all = await listDevices(exec);
      return all.ok && !all.value.some((d) => d.udid === id && d.state !== "Shutdown");
    },
  };
}
export const simStopper: Stopper = stopper(systemExec);
export interface DeviceRequest {
  name?: string;
  runtime?: string;
  udid?: string;
}
export interface SimHold {
  device: SimDevice;
  release(): Promise<TeardownReport>;
}
export async function hold(
  exec: Exec,
  stateDir: string,
  want?: DeviceRequest,
): Promise<Answer<SimHold>> {
  // Serialize the transition from no holder to one and from one to none, including the actual shutdown.
  const lock = () =>
    acquire({
      path: join(stateDir, "sim-transition.lock"),
      liveness: { mode: "pid" },
      signal: AbortSignal.timeout(90000),
    });
  const l = await lock();
  if (!l.ok) return fail("PROFILE_LOCKED", "Simulator ownership is busy");
  try {
    const all = await listDevices(exec);
    if (!all.ok) return all;
    const choice = pickDevice(all.value, want);
    if (!choice.ok) return choice;
    const device = choice.value,
      id = device.udid;
    const session = randomUUID();
    const holders = createHolders<"sim">(stateDir);
    const reg = createStopperRegistry(["sim"] as const);
    reg.register("sim", stopper(exec));
    const owner = inProcessOwner(
      nodeTeardownDeps({ stoppers: reg, exec, holders, saveRecord: async () => {} }),
      { session },
    );
    // Only sessions inheriting a toolkit boot appear in the managed holder set.
    const boot = bootPlan(device.state).boot;
    const managed = boot || (await holders.others("sim", id, session)).length > 0;
    const helper = spawnGroup(
      process.execPath,
      ["-e", "process.stdin.resume()", "hold", "sim", id],
      { env: {}, stdio: ["pipe", "ignore", "ignore"] },
    );
    if (!helper.ok) return fail("LAUNCH_FAILED", "Could not create simulator holder");
    if (boot && (await exec("xcrun", ["simctl", "boot", id])).code) {
      helper.value.stdin?.end();
      return fail("LAUNCH_FAILED", "Simulator did not boot");
    }
    if (managed) {
      await holders.add("sim", id, { session, pid: process.pid });
      owner.claim({ kind: "resource", type: "sim", id, startedByUs: true });
    }
    const cleanup = async (): Promise<TeardownReport> => {
      helper.value.stdin?.end();
      if (!managed) return { complete: true, items: [{ what: "simulator", outcome: "kept" }] };
      const report = await owner.cleanup();
      return {
        ...report,
        items: report.items.map(({ outcome }) => ({ what: "simulator", outcome })),
      };
    };
    if ((await exec("xcrun", ["simctl", "bootstatus", id], { timeoutMs: 90000 })).code) {
      await cleanup();
      return fail("LAUNCH_FAILED", "Simulator was not ready");
    }
    return ok({
      device,
      async release() {
        const lease = await lock();
        if (!lease.ok)
          return { complete: false, items: [{ what: "simulator", outcome: "failed" }] };
        try {
          return await cleanup();
        } finally {
          lease.value.release();
        }
      },
    });
  } finally {
    l.value.release();
  }
}
