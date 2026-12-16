import {
  type A11yNode,
  type DriveErrorCode,
  type DriveFailure,
  DriveFailures,
  type Point,
  type Rect,
} from "@keel-kit/drive";
import type { Exec } from "@keel-kit/proc";
import { err, ok, type Result } from "@keel-kit/result";
import { z } from "zod";
export type Answer<T> = Result<T, DriveFailure>;
export function fail(
  kind: DriveErrorCode,
  message: string,
  hint = "Check the simulator, target and installed tools with drive doctor sim.",
): Answer<never> {
  return err(DriveFailures.make(kind, message, { hint }));
}
export interface SimDevice {
  name: string;
  runtime: string;
  udid: string;
  state: string;
  deviceTypeIdentifier?: string;
}
const deviceList = z.object({
  devices: z.record(
    z.string(),
    z.array(
      z.object({
        name: z.string(),
        udid: z.string(),
        state: z.string(),
        deviceTypeIdentifier: z.string().exactOptional(),
        isAvailable: z.boolean().optional(),
      }),
    ),
  ),
});
export async function listDevices(exec: Exec): Promise<Answer<SimDevice[]>> {
  const r = await exec("xcrun", ["simctl", "list", "devices", "available", "-j"]);
  if (r.code) return fail("TOOL_MISSING", "Cannot list simulators");
  try {
    const { devices } = deviceList.parse(JSON.parse(r.stdout));
    return ok(
      Object.entries(devices)
        .filter(([rt]) => rt.includes("iOS-"))
        .flatMap(([rt, rows]) =>
          rows
            .filter((d) => d.isAvailable !== false && d.udid && d.state && d.name)
            .map((d) => ({ ...d, runtime: rt.split("iOS-")[1]?.replaceAll("-", ".") ?? rt })),
        ),
    );
  } catch {
    return fail("DEVICE_UNREACHABLE", "Unexpected simulator list");
  }
}
const compare = new Intl.Collator("en", { numeric: true });
export function pickDevice(
  all: readonly SimDevice[],
  want?: { name?: string; runtime?: string; udid?: string },
): Answer<SimDevice> {
  const model = (d: SimDevice) => d.deviceTypeIdentifier ?? d.name;
  const pro = (d: SimDevice) => Number(/\bPro\b/.test(model(d)));
  const hit = all
    .filter(
      (d) =>
        (!want?.name || d.name === want.name) &&
        (!want?.runtime || d.runtime === want.runtime) &&
        (!want?.udid || d.udid === want.udid),
    )
    .toSorted(
      (a, b) =>
        compare.compare(b.runtime, a.runtime) ||
        pro(b) - pro(a) ||
        compare.compare(model(b), model(a)) ||
        a.udid.localeCompare(b.udid),
    )[0];
  return hit ? ok(hit) : fail("DEVICE_NOT_FOUND", "No matching simulator");
}
export function bootPlan(state: string): { boot: boolean; startedByUs: boolean } {
  const boot = state === "Shutdown";
  return { boot, startedByUs: boot };
}
export async function ensureSoftwareKeyboardPref(
  exec: Exec,
): Promise<"ok" | "changed-needs-relaunch"> {
  const args = ["com.apple.iphonesimulator", "ConnectHardwareKeyboard"];
  const r = await exec("defaults", ["read", ...args]);
  if (!r.code && r.stdout.trim() === "0") return "ok";
  if ((await exec("defaults", ["write", ...args, "-bool", "false"])).code)
    throw new Error("Cannot set simulator software keyboard preference");
  return "changed-needs-relaunch";
}
const version = (v: string) => v.match(/\d+\.\d+\.\d+/)?.[0];
export function pickAxe(c: readonly { path: string; version: string }[]): string {
  return (
    c
      .filter((x) => version(x.version))
      .toSorted((a, b) => compare.compare(version(b.version) ?? "", version(a.version) ?? ""))[0]
      ?.path ?? "axe"
  );
}
export function inspectorSocket(lsofU: string, udid: string): string | undefined {
  const lines = lsofU.split("\n").filter((l) => l.startsWith("launchd_s"));
  const pid = lines
    .find((l) => l.includes(".SimDevice." + udid + "/") || l.includes("/" + udid + "/"))
    ?.split(/\s+/)[1];
  if (!pid) return undefined;
  return lines
    .find((l) => l.split(/\s+/)[1] === pid && l.endsWith("/com.apple.webinspectord_sim.socket"))
    ?.match(/\/.+$/)?.[0];
}
export function proxyEnv(socket: string): Record<string, string> {
  return { USBMUXD_SOCKET_ADDRESS: "unix:" + socket + ".disabled" };
}
export interface VisualViewport {
  width: number;
  height: number;
  offsetTop: number;
  offsetLeft: number;
  scale: number;
}
export interface Calibration {
  key: string;
  dx: number;
  dy: number;
}
export function calibrationPoint(
  v: VisualViewport,
  prev: Calibration | null,
  override?: Point,
): Point {
  return (
    override ?? {
      unit: "pt",
      x: Math.round(v.width / 2 + (prev?.dx ?? 0)),
      y: Math.round(v.height / 2 + (prev?.dy ?? 0)),
    }
  );
}
export function calibrationFrom(
  key: string,
  touched: Point,
  seen: { clientX: number; clientY: number },
): Calibration {
  return { key, dx: touched.x - seen.clientX, dy: touched.y - seen.clientY };
}
export function toScreen(client: Point, cal: Calibration): Point {
  return client.unit === "pt" ? client : { unit: "pt", x: client.x + cal.dx, y: client.y + cal.dy };
}
export type Verdict = "verified" | "unverified" | "missed";
export interface TapAim {
  matches: boolean;
  native?: boolean;
}
export interface TapSeen extends TapAim {
  clientX: number;
  clientY: number;
}
export function aimVerdict(_sel: string, aim: TapAim): Verdict {
  return aim.matches ? "verified" : "missed";
}
export function tapVerdict(_sel: string, aimed: Point, seen: TapSeen | null): Verdict {
  if (!seen || seen.native) return "unverified";
  return seen.matches && Math.hypot(seen.clientX - aimed.x, seen.clientY - aimed.y) <= 2
    ? "verified"
    : "missed";
}
export interface AxNode {
  type?: string;
  role?: string;
  AXLabel?: string;
  AXValue?: string | number;
  AXUniqueId?: string;
  frame?: Rect;
  children?: AxNode[];
}
export function* nodes(root: AxNode): Generator<AxNode> {
  yield root;
  for (const child of root.children ?? []) yield* nodes(child);
}
export function accessible(n: AxNode): A11yNode {
  return {
    role: n.type ?? n.role ?? "unknown",
    ...(n.AXLabel ? { name: n.AXLabel } : {}),
    ...(n.AXUniqueId ? { id: n.AXUniqueId } : {}),
    ...(n.AXValue != null ? { value: String(n.AXValue) } : {}),
    ...(n.frame ? { frame: { ...n.frame, unit: "pt" } } : {}),
    ...(n.children ? { children: n.children.map(accessible) } : {}),
  };
}
export function center(r: Rect): Point {
  return { unit: r.unit ?? "pt", x: r.x + r.width / 2, y: r.y + r.height / 2 };
}
export function keyboardUp(i: {
  layoutFrame?: Rect;
  screen: { width: number; height: number };
  vvShrank?: boolean;
  webContent: boolean;
}): { up: boolean; why: string } {
  const r = i.layoutFrame;
  if (
    !r ||
    r.width <= 0 ||
    r.height <= 0 ||
    r.x >= i.screen.width ||
    r.y >= i.screen.height ||
    r.y + r.height <= 0 ||
    r.x + r.width <= 0
  )
    return { up: false, why: "No keyboard on screen" };
  if (i.webContent && !i.vvShrank) return { up: false, why: "Viewport has not shrunk" };
  return { up: true, why: "Keyboard visible" };
}
export interface KeyboardMap {
  frame: Rect;
  keys: Record<string, Point>;
  predictions: { label: string; at: Point }[];
}
const aliases: Record<string, string> = {
  space: " ",
  return: "\n",
  period: ".",
  comma: ",",
  "question mark": "?",
  apostrophe: "'",
  "exclamation mark": "!",
  ampersand: "&",
  "at sign": "@",
  colon: ":",
  slash: "/",
  hyphen: "-",
  underscore: "_",
  "number sign": "#",
  "dollar sign": "$",
  "left parenthesis": "(",
  "right parenthesis": ")",
  "quotation mark": '"',
  "more numbers": "123",
  "more symbols": "#+=",
  "more letters": "ABC",
};
export function parseKeyboard(tree: AxNode): KeyboardMap | null {
  const all = [...nodes(tree)];
  const layout = all.find((n) => n.AXUniqueId?.startsWith("UIKeyboardLayoutStar"));
  if (!layout?.frame) return null;
  const keys: Record<string, Point> = Object.create(null);
  for (const n of nodes(layout)) {
    if (!n.frame) continue;
    if (n.AXUniqueId) keys[n.AXUniqueId] = center(n.frame);
    if (typeof n.AXLabel !== "string") continue;
    const label = n.AXLabel.trim() || "space";
    keys[label] = center(n.frame);
    const alias = aliases[label.toLowerCase()];
    if (alias) keys[alias] = center(n.frame);
  }
  const predictions: { label: string; at: Point }[] = [];
  const row = all.find((n) => n.AXLabel === "Typing Predictions");
  if (row)
    for (const n of nodes(row))
      if (n !== row && n.AXLabel && n.frame)
        predictions.push({ label: n.AXLabel, at: center(n.frame) });
  return { frame: layout.frame, keys, predictions };
}
export interface KeyTap {
  key: string;
  at: Point;
  consumes: boolean;
}
export function planKeys(text: string, map: KeyboardMap): KeyTap[] {
  const taps: KeyTap[] = [];
  for (const key of text) {
    const { keys } = map;
    if (keys[key]) {
      taps.push({ key, at: keys[key], consumes: true });
      continue;
    }
    const letters = !!(keys["q"] || keys["Q"]);
    const via = letters === /[a-z]/i.test(key) ? "shift" : "more";
    const at = keys[via] ?? keys[via.toUpperCase()];
    if (at) taps.push({ key: via, at, consumes: false });
    break;
  }
  return taps;
}
