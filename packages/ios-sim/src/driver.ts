import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { systemClock } from "@keel-kit/base";
import {
  type A11yNode,
  type Artifact,
  type Condition,
  checkPoint,
  checkTimeout,
  DEFAULT_TIMEOUT_MS,
  type Driver,
  type Locator,
  type Measurement,
  type OpenTarget,
  type Point,
  pollUntil,
  type SessionState,
  type TeardownReport,
  type TypeVia,
  unsupported,
  urlMatches,
  type Verb,
} from "@keel-kit/drive";
import { artifact, destination } from "@keel-kit/drive/node";
import { redactUrl } from "@keel-kit/log/redact";
import { type Exec } from "@keel-kit/proc";
import { err, ok } from "@keel-kit/result";
import {
  type Answer,
  type AxNode,
  accessible,
  type Calibration,
  calibrationFrom,
  calibrationPoint,
  center,
  ensureSoftwareKeyboardPref,
  fail,
  inspectorSocket,
  type KeyboardMap,
  keyboardUp,
  nodes,
  parseKeyboard,
  planKeys,
  type TapSeen,
  tapVerdict,
  toScreen,
  type VisualViewport,
} from "./core.ts";
import { type DeviceRequest, hold, type SimHold, systemExec } from "./owner.ts";
import { type PageInfo, page } from "./page.ts";
import { Rdp } from "./rdp.ts";

export interface SimOptions {
  scratch: string;
  stateDir: string;
  exec?: Exec;
  device?: DeviceRequest;
  app?: { bundle: string; args?: string[] };
  url?: string;
  calibrateAt?: Point;
  axe?: string;
}
export interface CopySpec {
  bundle: string;
  relativePath: string;
  localPath: string;
}
const closed = () => fail("USAGE", "Session closed");
const absent = () => fail("TARGET_NOT_FOUND", "Target not found");
const clock = systemClock();
export class SimDriver implements Driver {
  readonly kind = "ios-sim";
  readonly capabilities: ReadonlySet<Verb> = new Set<Verb>([
    "open",
    "tree",
    "tap",
    "type",
    "key",
    "scroll",
    "wait",
    "measure",
    "shot",
    "eval",
    "drag",
  ]);
  private options: SimOptions;
  private exec: Exec;
  private held: SimHold;
  private closing: Promise<TeardownReport> | undefined;
  private rdp: Rdp | undefined;
  private cal: Calibration | null = null;
  private height = 0;
  private constructor(o: SimOptions, held: SimHold) {
    this.options = o;
    this.held = held;
    this.exec = o.exec ?? systemExec;
  }
  static async start(o: SimOptions): Promise<Answer<SimDriver>> {
    if (o.url && o.app) return fail("USAGE", "Choose a URL or an app");
    const r = await hold(o.exec ?? systemExec, o.stateDir, o.device);
    if (!r.ok) return r;
    const d = new SimDriver(o, r.value);
    try {
      const open = o.url
        ? await d.open({ url: o.url })
        : o.app
          ? await d.open({ app: o.app.bundle, args: o.app.args ?? [] })
          : ok({});
      if (!open.ok) {
        await d.close();
        return open;
      }
      return ok(d);
    } catch (e) {
      await d.close();
      throw e;
    }
  }
  private get id() {
    return this.held.device.udid;
  }
  private axe(...args: string[]) {
    return this.exec(this.options.axe ?? "axe", [...args, "--udid", this.id]);
  }
  private ctl(cmd: string, ...args: string[]) {
    return this.exec("xcrun", ["simctl", cmd, this.id, ...args]);
  }
  private async ax(): Promise<Answer<AxNode>> {
    if (this.closing) return closed();
    const r = await this.axe("describe-ui");
    if (!r.code)
      try {
        const data = JSON.parse(r.stdout);
        const root = Array.isArray(data) ? data[0] : data;
        if (root?.role || root?.type) return ok(root);
      } catch {}
    return fail("DEVICE_UNREACHABLE", "No simulator accessibility tree");
  }
  async tree(): Promise<Answer<A11yNode>> {
    const a = await this.ax();
    return a.ok ? ok(accessible(a.value)) : a;
  }
  async open(to: OpenTarget): Promise<Answer<{ pid?: number }>> {
    if (this.closing) return closed();
    this.rdp?.close();
    this.rdp = undefined;
    this.cal = null;
    if ("app" in to) {
      const env: Record<string, string> = {};
      for (const [k, v] of Object.entries(to.env ?? {})) env["SIMCTL_CHILD_" + k] = v;
      const r = await this.exec(
        "xcrun",
        [
          "simctl",
          "launch",
          ...(to.relaunch ? ["--terminate-running-process"] : []),
          this.id,
          to.app,
          ...(to.args ?? []),
        ],
        { env },
      );
      const pid = Number(r.stdout.split(":").at(-1));
      return r.code
        ? fail("LAUNCH_FAILED", "Could not open simulator app")
        : ok(Number.isSafeInteger(pid) && pid > 0 ? { pid } : {});
    }
    if (!URL.canParse(to.url) || !/^https?:/.test(to.url))
      return fail("USAGE", "Use an HTTP or HTTPS URL");
    const url = new URL(to.url).href;
    if ((await this.ctl("openurl", url)).code) return fail("LAUNCH_FAILED", "Could not open URL");
    const socket = inspectorSocket((await this.exec("lsof", ["-U"])).stdout, this.id);
    if (!socket) return fail("ATTACH_FAILED", "No simulator inspector socket");
    const r = await Rdp.connect({ socket, target: { url } });
    if (!r.ok) return r;
    this.rdp = r.value;
    const size = await this.evaluate<number>("visualViewport.height");
    if (!size.ok) return size;
    this.height = size.value;
    return ok({});
  }
  private async evaluate<T>(js: string): Promise<Answer<T>> {
    if (this.closing) return closed();
    return this.rdp ? this.rdp.eval<T>(js) : fail("ATTACH_FAILED", "Open a web page first");
  }
  async eval(js: string): Promise<Answer<unknown>> {
    return this.evaluate<unknown>(js);
  }
  private async locate(loc: Locator): Promise<Answer<PageInfo | null>> {
    if (this.closing) return closed();
    if (loc.by === "point") {
      const bad = checkPoint(this.kind, loc.at);
      if (bad) return err(bad);
      return ok({ rect: { ...loc.at, width: 0, height: 0 }, visible: true, text: "" });
    }
    if (this.rdp) return this.evaluate(page("find", loc));
    const r = await this.ax();
    if (!r.ok) return r;
    const n = [...nodes(r.value)].find((x) => {
      switch (loc.by) {
        case "id":
          return x.AXUniqueId === loc.id;
        case "label":
          return x.AXLabel === loc.label;
        case "text":
          return loc.exact ? x.AXLabel === loc.text : x.AXLabel?.includes(loc.text);
        case "role":
          return (
            x.type?.toLowerCase() === loc.role.toLowerCase() &&
            (!loc.name || x.AXLabel === loc.name)
          );
        default:
          return false;
      }
    });
    return ok(
      n?.frame ? { rect: { ...n.frame, unit: "pt" }, text: n.AXLabel ?? "", visible: true } : null,
    );
  }
  private async touch(at: Point, ms = 0): Promise<Answer<void>> {
    if (this.closing) return closed();
    const r = await this.axe(
      "touch",
      "-x",
      String(Math.round(at.x)),
      "-y",
      String(Math.round(at.y)),
      "--down",
      "--up",
      ...(ms ? ["--delay", String(ms / 1000)] : []),
    );
    return r.code ? fail("DEVICE_UNREACHABLE", "Touch failed") : ok();
  }
  private async convert(p: Point): Promise<Answer<Point>> {
    const bad = checkPoint(this.kind, p);
    if (bad) return err(bad);
    if (p.unit === "pt") return ok(p);
    const view = await this.evaluate<VisualViewport>(page("viewport"));
    if (!view.ok) return view;
    const v = view.value,
      key = JSON.stringify(v);
    if (v.scale !== 1) return fail("USAGE", "Use an unzoomed viewport for CSS taps");
    if (!this.cal || this.cal.key !== key) {
      const mark = calibrationPoint(v, this.cal, this.options.calibrateAt);
      const guard = await this.evaluate(page("calibrate"));
      if (!guard.ok) return guard;
      const tap = await this.touch(mark);
      const seen = await this.evaluate<TapSeen | null>(page("seen"));
      if (!tap.ok) return tap;
      if (!seen.ok || !seen.value)
        return fail(
          "TAP_MISSED",
          "Calibration not observed",
          "Set --calibrate-at to a visible point inside the page.",
        );
      this.cal = calibrationFrom(key, mark, seen.value);
    }
    return ok(toScreen(p, this.cal));
  }
  async tap(loc: Locator, o?: { holdMs?: number }): ReturnType<Driver["tap"]> {
    const found = await this.locate(loc);
    if (!found.ok) return found;
    if (!found.value) return absent();
    const at = center(found.value.rect),
      p = await this.convert(at);
    if (!p.ok) return p;
    if (at.unit === "css") {
      const aim = await this.evaluate<boolean>(page("arm", loc, at));
      if (!aim.ok) return aim;
      if (!aim.value) return fail("TARGET_COVERED", "Another element covers the target");
    }
    const result = await this.touch(p.value, o?.holdMs);
    if (!result.ok) return result;
    if (at.unit === "pt") return ok({ at, landing: "unverified" });
    const seen = await this.evaluate<TapSeen | null>(page("seen"));
    const landing = tapVerdict(loc.by, at, seen.ok ? seen.value : null);
    return landing === "missed"
      ? fail("TAP_MISSED", "Touch missed target")
      : ok({ at: p.value, landing });
  }
  async drag(
    from: Point,
    to: Point,
    o?: { ms?: number; pressMs?: number; holdMs?: number },
  ): Promise<Answer<void>> {
    if (this.closing) return closed();

    const a = await this.convert(from);
    if (!a.ok) return a;
    const b = await this.convert(to);
    if (!b.ok) return b;
    const r = await this.axe(
      "swipe",
      "--start-x",
      String(a.value.x),
      "--start-y",
      String(a.value.y),
      "--end-x",
      String(b.value.x),
      "--end-y",
      String(b.value.y),
      "--pre-delay",
      String((o?.pressMs ?? 0) / 1000),
      "--post-delay",
      String((o?.holdMs ?? 0) / 1000),
      "--duration",
      String((o?.ms ?? 300) / 1000),
    );
    return r.code ? fail("DEVICE_UNREACHABLE", "Swipe failed") : ok();
  }
  async scroll(o: { dy?: number; into?: Locator }): Promise<Answer<void>> {
    const r = await this.evaluate<boolean>(
      page("scroll", o.into, { x: 0, y: o.dy ?? 0, unit: "css" }),
    );
    return r.ok ? (r.value ? ok() : absent()) : r;
  }
  private async keyboard(): Promise<Answer<KeyboardMap>> {
    const r = await this.ax();
    if (!r.ok) return r;
    const map = parseKeyboard(r.value);
    const screen = r.value.frame;
    const h = this.rdp ? await this.evaluate<number>("visualViewport.height") : undefined;
    if (
      !screen ||
      !map ||
      !keyboardUp({
        layoutFrame: map.frame,
        screen,
        webContent: !!this.rdp,
        vvShrank: !!h?.ok && h.value < this.height,
      }).up
    )
      return fail("KEYBOARD_NOT_UP", "Keyboard not visible");
    return ok(map);
  }
  async resetKeyboard(): Promise<Answer<string>> {
    if (this.closing) return closed();
    try {
      return ok(await ensureSoftwareKeyboardPref(this.exec));
    } catch {
      return fail("DEVICE_UNREACHABLE", "Could not switch to the software keyboard");
    }
  }
  async keyboardMap(): Promise<Answer<KeyboardMap>> {
    return this.keyboard();
  }
  async predict(pick: number | string): Promise<Answer<void>> {
    const k = await this.keyboard();
    if (!k.ok) return k;
    const p =
      typeof pick === "number"
        ? k.value.predictions[pick]
        : k.value.predictions.find((x) => x.label === pick);
    return p ? this.touch(p.at) : absent();
  }
  async key(name: string): Promise<Answer<void>> {
    const k = await this.keyboard();
    if (!k.ok) return k;
    const point = k.value.keys[name];
    return point ? this.touch(point) : absent();
  }
  async type(
    text: string,
    o?: { into?: Locator; replace?: boolean; via?: TypeVia },
  ): ReturnType<Driver["type"]> {
    if (this.closing) return closed();
    if (o?.via === "runner") return fail("USAGE", "Choose set or keys");
    if (o?.into) {
      const r = await this.tap(o.into);
      if (!r.ok) return r;
    }
    const keys = o?.via === "keys" || (!o?.via && !this.rdp);
    if (keys && o?.replace && !this.rdp) return fail("USAGE", "Replace requires a web field");
    const before = this.rdp ? await this.evaluate<string | null>(page("read")) : undefined;
    if (before && (!before.ok || before.value === null))
      return fail("TYPE_MISMATCH", "No editable field focused");
    if (!keys || o?.replace) {
      const r = await this.evaluate(
        page("set", undefined, undefined, keys ? "" : text, o?.replace),
      );
      if (!r.ok) return r;
    }
    if (keys) {
      let remaining = text;
      for (let budget = 4 * text.length + 1; remaining && budget > 0; budget--) {
        const map = await this.keyboard();
        if (!map.ok) return map;
        const tap = planKeys(remaining, map.value)[0];
        if (!tap) return fail("TYPE_MISMATCH", "Key unavailable");
        const t = await this.touch(tap.at);
        if (!t.ok) return t;
        if (tap.consumes) remaining = remaining.slice(tap.key.length);
      }
      if (remaining) return fail("TYPE_MISMATCH", "No keyboard layer with the requested character");
    }
    if (!this.rdp) return ok({});
    const r = await this.evaluate<string>(page("read"));
    if (!r.ok) return r;
    return r.value === (!o?.replace && before?.ok ? (before.value ?? "") : "") + text
      ? ok({ value: r.value })
      : fail("TYPE_MISMATCH", "Typed text did not match read-back");
  }
  async state(): Promise<SessionState> {
    const base: SessionState = {
      kind: this.kind,
      closed: !!this.closing,
      tracing: false,
      marks: { logs: 0, requests: 0 },
    };
    if (this.closing) return base;
    const info = this.rdp
      ? await this.evaluate<{ url: string; title: string }>(
          "({url:location.href,title:document.title})",
        )
      : undefined;
    const ax = await this.ax();
    return {
      ...base,
      ...(info?.ok ? { url: redactUrl(info.value.url), title: info.value.title } : {}),
      ...(ax.ok && ax.value.AXLabel ? { app: ax.value.AXLabel } : {}),
      keyboardUp: (await this.keyboard()).ok,
    };
  }
  private async probe(c: Condition): Promise<Answer<{ met: boolean; last: string }>> {
    if (this.closing) return closed();
    let met = false;
    switch (c.kind) {
      case "keyboard":
        met = (await this.keyboard()).ok === c.up;
        break;
      case "frontmost":
        met = (await this.state()).app === c.app;
        break;
      case "url":
        met = urlMatches((await this.state()).url ?? "", c.pattern);
        break;
      case "text": {
        const r = await this.locate({ by: "text", text: c.text });
        if (!r.ok) return r;
        met = !!r.value;
        break;
      }
      case "visible":
      case "hidden": {
        const r = await this.locate(c.at);
        if (!r.ok) return r;
        met = !!r.value?.visible === (c.kind === "visible");
        break;
      }
      case "js": {
        const r = await this.eval(c.expr);
        if (!r.ok) return r;
        met = !!r.value;
        break;
      }
      case "quiet":
        return fail("USAGE", "No request ledger on this target");
    }
    return ok({ met, last: met ? "met" : "not met" });
  }
  async wait(c: Condition, o?: { timeoutMs?: number }): ReturnType<Driver["wait"]> {
    if (this.closing) return closed();
    const timeoutMs = o?.timeoutMs ?? DEFAULT_TIMEOUT_MS[this.kind],
      bad = checkTimeout(timeoutMs);
    if (bad) return err(bad);
    return pollUntil(
      async () => {
        const r = await this.probe(c);
        return r.ok ? r.value : r.error;
      },
      { condition: c, clock, timeoutMs },
    );
  }
  async measure(
    at: readonly Locator[],
    o?: { expect?: readonly Condition[] },
  ): Promise<Answer<Measurement[]>> {
    if (this.closing) return closed();
    const rows: Measurement[] = [];
    for (const loc of at) {
      const r = await this.locate(loc);
      if (!r.ok) return r;
      rows.push({ of: "locator", at: loc, found: !!r.value, ...r.value });
    }
    for (const condition of o?.expect ?? []) {
      const r = await this.probe(condition);
      if (!r.ok) return r;
      rows.push({ of: "expect", condition, ...r.value });
    }
    return ok(rows);
  }
  async shot(name: string = randomUUID()): Promise<Answer<Artifact>> {
    if (this.closing) return closed();
    const path = destination(this.options.scratch, name, "png");
    if (!path.ok) return path;
    const r = await this.ctl("io", "screenshot", path.value);
    return r.code
      ? fail("DEVICE_UNREACHABLE", "Screenshot failed")
      : artifact(path.value, "screenshot", "image/png");
  }
  async install(path: string): Promise<Answer<void>> {
    if (this.closing) return closed();
    return (await this.ctl("install", path)).code
      ? fail("LAUNCH_FAILED", "Cannot install app")
      : ok();
  }
  private async copy(o: CopySpec, into: boolean): Promise<Answer<void>> {
    if (this.closing) return closed();
    const container = await this.ctl("get_app_container", o.bundle, "data");
    if (container.code || !isAbsolute(container.stdout.trim())) return absent();
    try {
      const dir = await realpath(container.stdout.trim());
      const file = resolve(dir, o.relativePath);
      const parent = await realpath(resolve(file, ".."));
      const rel = relative(dir, parent);
      if (rel === ".." || rel.startsWith("../") || isAbsolute(rel))
        return fail("USAGE", "Outside app container");
      const resolved = into ? file : await realpath(file);
      if (!into && relative(dir, resolved).startsWith(".."))
        return fail("USAGE", "Outside app container");
      const local = into ? ok(o.localPath) : destination(this.options.scratch, o.localPath, "bin");
      if (!local.ok) return local;
      await copyFile(
        into ? local.value : resolved,
        into ? resolved : local.value,
        constants.COPYFILE_EXCL,
      );
      return ok();
    } catch {
      return fail("USAGE", "Check the source and use a new destination");
    }
  }
  async copyTo(o: CopySpec): Promise<Answer<void>> {
    return this.copy(o, true);
  }
  async copyFrom(o: CopySpec): Promise<Answer<void>> {
    return this.copy(o, false);
  }
  async logs(): ReturnType<Driver["logs"]> {
    return unsupported("logs", this);
  }
  async requests(): ReturnType<Driver["requests"]> {
    return unsupported("requests", this);
  }
  async pinch(): ReturnType<Driver["pinch"]> {
    return unsupported("pinch", this);
  }
  async trace(): ReturnType<Driver["trace"]> {
    return unsupported("trace", this);
  }
  async close(): Promise<TeardownReport> {
    if (this.closing) {
      const report = await this.closing;
      return report.complete ? { complete: true, items: [] } : report;
    }
    this.rdp?.close();
    this.closing = this.held.release();
    const result = await this.closing;
    if (!result.complete) this.closing = undefined;
    return result;
  }
}
