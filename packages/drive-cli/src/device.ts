import { needsOwnerFailure } from "@keel-kit/drive";
import { deviceAlias, deviceId, readMachineConfig } from "@keel-kit/drive/node";
import {
  claimLease,
  currentLease,
  leaseCaller,
  MAX_LEASE_MINUTES,
  releaseLease,
  requireLease,
} from "@keel-kit/proc/lease";
import { err, ok } from "@keel-kit/result";
import {
  type Answer,
  type Command,
  clock,
  type Env,
  failure,
  opt,
  roots,
  usage,
} from "./common.ts";
export async function owner(env: Env): Promise<number> {
  return (await leaseCaller(env)).ownerPid;
}
export async function deviceCommand(c: Command, env: Env, checkOnly = false): Promise<Answer> {
  const { stateDir, paths } = roots(env);
  const config = readMachineConfig(paths);
  if (!config.ok) return config;
  const { verb, args } = c;
  const action = ["claim", "release"].includes(verb);
  const alias = action ? args[0] : deviceAlias(c, env);
  const device = deviceId(config.value, alias);

  const target = verb === "doctor" ? args[0] : verb;
  const moduleName = target === "android" ? "android" : target === "sim" ? "ios-sim" : "ios-device";
  const load = async () => {
    const name = "@keel-kit/" + moduleName;
    const adapter: unknown = await import(name).catch(() => undefined);
    if (!adapter) return failure("TOOL_MISSING", "Cannot load " + name, "Install " + name + ".");
    if (
      adapter &&
      typeof adapter === "object" &&
      "driveCommand" in adapter &&
      typeof adapter.driveCommand === "function"
    ) {
      return await adapter.driveCommand(c, env);
    }
    return failure(
      "UNSUPPORTED",
      "No command adapter for " + name,
      "Check the installed target version.",
    );
  };
  if ((verb === "doctor" && target !== "phone") || target === "sim") return load();
  if (!device) return action ? usage("Choose an alias from drive.json") : consent();
  const { ownerPid, holder } = await leaseCaller(env);
  const live = await currentLease(device, stateDir);
  if (live?.external)
    return failure("RUNNER_SHARED", "External lease active", "Wait for handback.");
  if (verb === "claim") {
    const minutes = Number(opt(c, "minutes")),
      reason = opt(c, "reason")?.trim();
    if (
      args.length !== 1 ||
      !reason ||
      !Number.isInteger(minutes) ||
      minutes <= 0 ||
      minutes > MAX_LEASE_MINUTES
    )
      return usage("claim ALIAS --minutes N --reason TEXT");
    const r = await claimLease({
      bindOwner: true,
      device,
      minutes,
      reason,
      holder,
      stateDir,
      clock,
      ownerPid,
    });
    if (!r.ok)
      return failure(
        r.error.kind === "lease_held" ? "LEASE_HELD" : "LAUNCH_FAILED",
        "Could not acquire lease",
        "Check the lease owner and state directory.",
      );
    return ok({ alias, until: r.value.until });
  }
  const r = await requireLease(device, holder, stateDir);
  if (!r.ok)
    return r.error.kind === "lease_held"
      ? failure("LEASE_HELD", "Another holder owns the lease")
      : consent();
  if (r.value.ownerPid !== ownerPid || r.value.external) return consent();
  if (checkOnly) return ok();
  if (verb === "release") {
    const released = await releaseLease(r.value, stateDir);
    return released.ok
      ? ok({ alias, released: true })
      : failure("LAUNCH_FAILED", "Could not release lease");
  }
  return load();
}

export const consent: () => Answer = () =>
  err(
    needsOwnerFailure(
      "consent-required",
      "A current device lease is required.",
      "Choose --device ALIAS and claim it with drive claim ALIAS --minutes N --reason TEXT.",
    ),
  );
