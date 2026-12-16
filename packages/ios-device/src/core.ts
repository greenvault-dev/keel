import { lstatSync, readdirSync } from "node:fs";
import { isIP } from "node:net";
import { basename } from "node:path";
import {
  type Artifact,
  artifactPath,
  DEFAULT_TIMEOUT_MS,
  type DriveErrorCode,
  type DriveFailure,
  DriveFailures,
  type NeedsOwnerReason,
  needsOwnerFailure,
} from "@keel-kit/drive";
import { assertInScratch } from "@keel-kit/drive/node";
import type { Exec, ExecOutput } from "@keel-kit/proc";
import { currentLease, type Lease } from "@keel-kit/proc/lease";
import { err, ok, type Result } from "@keel-kit/result";

export type Answer<T> = Result<T, DriveFailure>;
export function fail(
  kind: DriveErrorCode,
  message: string,
  hint = "Check the device, lease and runner configuration.",
): Answer<never> {
  return err(DriveFailures.make(kind, message, { hint }));
}
export function ownerFailure(reason: NeedsOwnerReason): DriveFailure {
  return needsOwnerFailure(
    reason,
    "Device needs attention: " + reason,
    reason === "consent-required"
      ? "Claim the alias from this session first."
      : "Check the device and the signed-in desktop before retrying.",
  );
}
export interface Access {
  lease: Lease;
  stateDir: string;
}
export async function authorize({ lease, stateDir }: Access): Promise<Answer<Lease>> {
  if (!lease?.device || !stateDir) return err(ownerFailure("consent-required"));
  const live = await currentLease(lease.device, stateDir);
  if (live?.external)
    return fail(
      "RUNNER_SHARED",
      "External lease active",
      "Wait for the other tool to release the runner.",
    );
  if (
    !live ||
    lease.external ||
    !live.ownerPid ||
    live.ownerPid !== lease.ownerPid ||
    live.holder !== lease.holder ||
    live.startedAt !== lease.startedAt ||
    live.device !== lease.device
  )
    return err(ownerFailure("consent-required"));
  return ok(live);
}
export function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v))
    : {};
}
export function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}
const reasons: [RegExp, NeedsOwnerReason][] = [
  [
    /errSecInternalComponent|user interaction is not allowed|keychain.*locked/i,
    "signing-needs-desktop",
  ],
  [
    /passcode|(?:timed out|timeout).*automation mode|automation.mode.*(?:time.?out|timed out|enable|failed)/i,
    "automation-passcode",
  ],
  [
    /developer mode.*(?:disabled|off|must be enabled|required)|enable developer mode/i,
    "developer-mode-off",
  ],
  [
    /trust this computer|not trusted|untrusted|trust prompt|pairing.*(?:pending|denied)|trust.*developer/i,
    "trust-prompt",
  ],
  [
    /device.*(?:\blocked|must be unlocked)|unlock (?:the |your )?device|password protected/i,
    "device-locked",
  ],
  [/sudo:.*password/i, "sudo-required"],
];
export function classifyRunnerLine(
  line: string,
): { needsOwner: NeedsOwnerReason } | { ready: true } | undefined {
  for (const [re, needsOwner] of reasons) if (re.test(line)) return { needsOwner };
  return line.includes("ServerURLHere->") ? { ready: true } : undefined;
}
export function classifyDevicectl(r: ExecOutput): DriveFailure | undefined {
  if (!r.code) return undefined;
  const output = r.stderr + "\n" + r.stdout;
  if (
    /does not support[^\n]*(?:capture|recording)|(?:capture|recording)[^\n]*not supported/i.test(
      output,
    )
  )
    return DriveFailures.make("UNSUPPORTED", "CoreDevice capture is unavailable on this device", {
      hint: "Stop the runner, then use drive harness run with a shot command or its XCTest recording.",
    });
  const state = classifyRunnerLine(output);
  if (state && "needsOwner" in state) return ownerFailure(state.needsOwner);
  if (r.code === 124) return ownerFailure("unknown-device-prompt");
  return DriveFailures.make(
    r.code === 127 || /unknown (?:sub)?command|unexpected argument/i.test(r.stderr)
      ? "TOOL_MISSING"
      : "DEVICE_UNREACHABLE",
    "CoreDevice command failed",
    { hint: "Check the selected Xcode, supported commands, pairing and device availability." },
  );
}
export async function ctl(
  exec: Exec,
  args: string[],
  timeoutMs: number = DEFAULT_TIMEOUT_MS["ios-device"],
): Promise<Answer<Record<string, unknown>>> {
  const r = await exec("xcrun", ["devicectl", "--json-output", "-", ...args], { timeoutMs });
  const e = classifyDevicectl(r);
  if (e) return err(e);
  try {
    const doc = obj(JSON.parse(r.stdout));
    if (obj(doc["info"])["outcome"] !== "failed" && doc["result"] !== undefined)
      return ok(obj(doc["result"]));
  } catch {}
  return fail(
    "DEVICE_UNREACHABLE",
    "No usable CoreDevice JSON",
    "Use Xcode with devicectl JSON output to stdout.",
  );
}
export interface IosDevice {
  udid: string;
  name: string;
  os: string;
  transport: "wired" | "network";
  available: boolean;
}
export async function listDevices(exec: Exec): Promise<Answer<IosDevice[]>> {
  const r = await ctl(exec, ["list", "devices"]);
  if (!r.ok) return r;
  const devices: unknown = r.value["devices"];
  if (!Array.isArray(devices)) return fail("DEVICE_UNREACHABLE", "Invalid device list");
  const all: IosDevice[] = [];
  for (const raw of devices) {
    const d = obj(raw),
      hw = obj(d["hardwareProperties"]),
      p = obj(d["deviceProperties"]),
      c = obj(d["connectionProperties"]);
    const udid = str(hw["udid"]);
    if (
      !udid ||
      hw["reality"] !== "physical" ||
      !/^(?:iPhone|iPad|iPod)/i.test(str(hw["deviceType"]) || str(hw["productType"]))
    )
      continue;
    all.push({
      udid,
      name: str(p["name"]),
      os: str(p["osVersionNumber"]),
      transport: c["transportType"] === "wired" ? "wired" : "network",
      available:
        c["pairingState"] === "paired" &&
        c["tunnelState"] !== "unavailable" &&
        c["transportType"] !== "none",
    });
  }
  return ok(all);
}
export function resolveDevice(
  all: readonly IosDevice[],
  want?: { udid?: string; alias?: string },
  aliases: Readonly<Record<string, string>> = {},
): Answer<IosDevice> {
  if (want?.alias !== undefined && want.udid !== undefined)
    return fail("USAGE", "Select one device");
  const id =
    want?.alias === undefined
      ? want?.udid
      : Object.hasOwn(aliases, want.alias)
        ? aliases[want.alias]
        : "";
  const matches = all.filter((d) => (id === undefined ? d.available : d.udid === id));
  const [device] = matches;
  if (!device) return fail("DEVICE_NOT_FOUND", "No matching physical device");
  if (matches.length > 1) return fail("USAGE", "Choose a single device alias");
  return device.available ? ok(device) : fail("DEVICE_UNREACHABLE", "Device unavailable");
}
export async function tunnelAddress(exec: Exec, udid: string): Promise<Answer<string>> {
  const r = await ctl(exec, ["device", "info", "details", "--device", udid]);
  if (!r.ok) return r;
  const connection = obj(r.value["connectionProperties"]);
  const addr = str(connection["tunnelIPAddress"]);
  if (obj(r.value["hardwareProperties"])["udid"] !== udid || !isIP(addr))
    return fail("TUNNEL_UNAVAILABLE", "No verified tunnel address");
  return ok(addr);
}
export function destination(scratch: string, name: string, ext: string): Answer<string> {
  const p = artifactPath(scratch, name, ext);
  if (!p.ok) return p;
  const safe = assertInScratch(p.value, scratch);
  if (!safe.ok) return safe;
  if (readdirSync(scratch).some((f) => f.toLowerCase() === basename(p.value).toLowerCase()))
    return fail("USAGE", "Output already exists");
  return p;
}
export function artifact(path: string, kind: Artifact["kind"], mime: string): Answer<Artifact> {
  try {
    const s = lstatSync(path);
    if (s.isFile() && s.size > 0) return ok({ path, kind, mime, bytes: s.size });
  } catch {}
  return fail("LAUNCH_FAILED", "Expected output file missing or empty");
}
export async function capture(
  exec: Exec,
  udid: string,
  o: { kind: "screenshot" | "recording"; dest: string; seconds?: number },
): Promise<Answer<Artifact>> {
  const movie = o.kind === "recording",
    seconds = movie ? (o.seconds ?? 0) : 0;
  if (movie && (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > 1800))
    return fail("USAGE", "Record 1 to 1800 seconds");
  const r = await exec(
    "xcrun",
    [
      "devicectl",
      "device",
      "capture",
      movie ? "screenrecording" : "screenshot",
      "--device",
      udid,
      "--destination",
      o.dest,
      ...(movie ? ["--duration", String(seconds)] : []),
    ],
    { timeoutMs: seconds * 1000 + DEFAULT_TIMEOUT_MS["ios-device"] },
  );
  const e = classifyDevicectl(r);
  return e ? err(e) : artifact(o.dest, o.kind, movie ? "video/mp4" : "image/png");
}
