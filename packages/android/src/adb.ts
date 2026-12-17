import {
  DEFAULT_TIMEOUT_MS,
  type DriveErrorCode,
  type DriveFailure,
  DriveFailures,
  type MachineConfig,
  needsOwnerFailure,
} from "@keel-kit/drive";
import { deviceId } from "@keel-kit/drive/node";
import { EXEC_EXIT, type Exec, type ExecOutput } from "@keel-kit/proc";
import { err, ok, type Result } from "@keel-kit/result";

export type Answer<T> = Result<T, DriveFailure>;

export function fail(
  kind: DriveErrorCode,
  message: string,
  hint = "Check the device and command arguments.",
): Answer<never> {
  return err(DriveFailures.make(kind, message, { hint }));
}

export interface AndroidDevice {
  serial: string;
  model: string;
  state: "device" | "unauthorized" | "offline";
  network: boolean;
}
export interface DeviceSelection {
  serial?: string;
  alias?: string;
}

function trust(): Answer<never> {
  return err(
    needsOwnerFailure(
      "trust-prompt",
      "Android debugging is unauthorized.",
      "Unlock the device and approve the debugging prompt.",
    ),
  );
}
function offline(network: boolean): Answer<never> {
  return fail(
    "DEVICE_UNREACHABLE",
    "Android device is offline.",
    network
      ? "Reconnect the wireless device with adb connect and retry."
      : "Check the connection and USB debugging.",
  );
}

export function transport(result: ExecOutput, network = false): Answer<ExecOutput> {
  if (result.code === EXEC_EXIT.cannotStart)
    return fail(
      "TOOL_MISSING",
      "Cannot start adb.",
      "Install Android SDK Platform-Tools and put adb on PATH.",
    );
  if (result.code === EXEC_EXIT.timedOut)
    return fail("WAIT_TIMEOUT", "adb timed out.", "Check the connection and remaining lease time.");
  if (result.code !== 0) {
    const text = result.stderr + "\n" + result.stdout;
    if (/device unauthorized|device is unauthorized|^unauthorized$/im.test(text)) return trust();
    if (/device offline|device .*not found|no devices\/emulators found|^offline$/im.test(text))
      return offline(network);
  }
  return ok(result);
}

/** Discovery without a selection reports a pending trust prompt immediately. A leased lookup only concerns the selected device. */
export async function listDevices(exec: Exec, serial?: string): Promise<Answer<AndroidDevice[]>> {
  const r = transport(
    await exec("adb", ["devices", "-l"], { timeoutMs: DEFAULT_TIMEOUT_MS.android }),
  );
  if (!r.ok) return r;
  if (r.value.code !== 0) return fail("DEVICE_UNREACHABLE", "Cannot list Android devices.");
  const devices: AndroidDevice[] = [];
  for (const row of r.value.stdout.split(/\r?\n/)) {
    const [id, state] = row.trim().split(/\s+/);
    if (!id || (serial !== undefined && serial !== id)) continue;
    if (state === "unauthorized") return trust();
    if (state !== "device" && state !== "offline") continue;
    devices.push({
      serial: id,
      state,
      model: /\bmodel:(\S+)/.exec(row)?.[1] ?? "",
      network: /:\d+$|\._adb-tls-connect\._tcp\.?$/.test(id),
    });
  }
  return ok(devices);
}

export function resolveDevice(
  all: readonly AndroidDevice[],
  want: DeviceSelection = {},
  aliases?: MachineConfig["aliases"],
): Answer<AndroidDevice> {
  const id =
    want.alias === undefined ? want.serial : deviceId(aliases ? { aliases } : {}, want.alias);
  if (want.alias !== undefined && (!id || (want.serial !== undefined && want.serial !== id)))
    return fail(
      "USAGE",
      "Unknown or conflicting device alias.",
      "Choose one configured alias from drive.json.",
    );
  const candidates = all.filter((d) => id === undefined || d.serial === id);
  if (candidates.length > 1)
    return fail(
      "USAGE",
      "More than one Android device matches.",
      "Select one device by alias or serial.",
    );
  const device = candidates[0];
  if (!device)
    return fail(
      "DEVICE_NOT_FOUND",
      "No matching Android device.",
      "Check adb devices and the alias in drive.json.",
    );
  if (device.state === "unauthorized") return trust();
  return device.state === "offline" ? offline(device.network) : ok(device);
}

export function signatureMismatch(out: string): boolean {
  return /INSTALL_FAILED_UPDATE_INCOMPATIBLE|signatures? do(?:es)? not match/i.test(out);
}
export function classifyInstall(out: string): DriveFailure | undefined {
  if (signatureMismatch(out))
    return DriveFailures.make("LAUNCH_FAILED", "The installed app has a different signature.", {
      hint: "Use a matching signing key or pass --reinstall to uninstall first. Uninstalling deletes app data.",
    });
  if (/INSTALL_FAILED_USER_RESTRICTED|user canceled installation/i.test(out))
    return needsOwnerFailure(
      "consent-required",
      "Installation is restricted.",
      "Check install permissions on the device.",
    );
  if (/\bFailure\b|INSTALL_(?:PARSE_)?FAILED|\berror:|failed to install/i.test(out))
    return DriveFailures.make("LAUNCH_FAILED", "APK installation failed.", {
      hint: "Check package compatibility, storage and signing.",
    });
  return undefined;
}

export function appendToList(existing: string, value: string, sep = ":"): string {
  const list = existing.trim();
  if (!list || list === "null") return value;
  return list.split(sep).includes(value) ? list : list + sep + value;
}

// adb shell joins argv with spaces before handing it to the remote shell.
export function shellArg(value: string): string {
  return /^[\w./:@+,=-]+$/.test(value) ? value : "'" + value.replaceAll("'", "'\\''") + "'";
}
