import { randomUUID } from "node:crypto";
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
  type TapReport,
  type TeardownReport,
  type TypeVia,
  unsupported,
  type Verb,
} from "@keel-kit/drive";
import type { Exec } from "@keel-kit/proc";
import { err, ok } from "@keel-kit/result";
import {
  type Access,
  type Answer,
  artifact,
  authorize,
  capture,
  ctl,
  destination,
  fail,
  obj,
} from "./core.ts";
import type { DragOptions, Runner, StartRunner } from "./runner.ts";

export interface CopySpec {
  bundle: string;
  source: string;
  destination: string;
}
export type AppLaunch = Extract<OpenTarget, { app: string }>;
export interface DeviceOptions extends Access {
  exec: Exec;
  scratch: string;
}
export class DeviceCommands {
  protected readonly options: DeviceOptions;
  constructor(options: DeviceOptions) {
    this.options = options;
  }
  protected async permit(): ReturnType<typeof authorize> {
    return authorize(this.options);
  }
  private async command(sub: string[], args: string[]) {
    const live = await this.permit();
    if (!live.ok) return live;
    return ctl(
      this.options.exec,
      ["device", ...sub, "--device", live.value.device, ...args],
      DEFAULT_TIMEOUT_MS.server,
    );
  }
  async install(path: string): Promise<Answer<void>> {
    const r = await this.command(["install", "app"], [path]);
    return r.ok ? ok() : r;
  }
  async uninstall(bundle: string): Promise<Answer<void>> {
    const r = await this.command(["uninstall", "app"], [bundle]);
    return r.ok ? ok() : r;
  }
  async terminate(pid: number): Promise<Answer<void>> {
    if (!Number.isSafeInteger(pid) || pid <= 0) return fail("USAGE", "Expected a positive pid");
    const r = await this.command(["process", "terminate"], ["--pid", String(pid), "--wait"]);
    return r.ok ? ok() : r;
  }
  async launch(o: AppLaunch): Promise<Answer<{ pid: number }>> {
    const r = await this.command(
      ["process", "launch"],
      [
        ...(o.relaunch === false ? [] : ["--terminate-existing"]),
        ...(o.env ? ["--environment-variables", JSON.stringify(o.env)] : []),
        o.app,
        ...(o.args?.length ? ["--", ...o.args] : []),
      ],
    );
    if (!r.ok) return r;
    const pid = obj(r.value["process"])["processIdentifier"];
    return typeof pid === "number" && pid > 0
      ? ok({ pid })
      : fail("LAUNCH_FAILED", "Launch returned no pid");
  }
  private async copy(direction: "from" | "to", o: CopySpec) {
    return this.command(
      ["copy", direction],
      [
        "--domain-type",
        "appDataContainer",
        "--domain-identifier",
        o.bundle,
        "--source",
        o.source,
        "--destination",
        o.destination,
      ],
    );
  }
  async copyTo(o: CopySpec): Promise<Answer<void>> {
    const r = await this.copy("to", o);
    return r.ok ? ok() : r;
  }
  async copyFrom(o: CopySpec): Promise<Answer<Artifact>> {
    const path = destination(
      this.options.scratch,
      o.destination,
      o.destination.includes(".") ? o.destination.split(".").at(-1) || "bin" : "bin",
    );
    if (!path.ok) return path;
    const r = await this.copy("from", { ...o, destination: path.value });
    return r.ok ? artifact(path.value, "file", "application/octet-stream") : r;
  }
  async record(seconds: number, name: string = randomUUID()): Promise<Answer<Artifact>> {
    const live = await this.permit();
    if (!live.ok) return live;
    if (live.value.until - Date.now() <= seconds * 1000)
      return fail("USAGE", "Recording exceeds lease");
    const path = destination(this.options.scratch, name, "mp4");
    return path.ok
      ? capture(this.options.exec, live.value.device, {
          kind: "recording",
          dest: path.value,
          seconds,
        })
      : path;
  }
}
function flatten(n: A11yNode): A11yNode[] {
  return [n, ...(n.children ?? []).flatMap(flatten)];
}
function find(nodes: A11yNode[], at: Locator) {
  return nodes.find((n) => {
    if (n.states?.includes("hidden")) return false;
    switch (at.by) {
      case "id":
        return n.id === at.id;
      case "label":
        return n.name === at.label;
      case "text":
        return [n.name, n.value].some((v) => (at.exact ? v === at.text : v?.includes(at.text)));
      case "role":
        return n.role.toLowerCase() === at.role.toLowerCase() && (!at.name || n.name === at.name);
      case "point": {
        const f = n.frame;
        return (
          !!f &&
          at.at.x >= f.x &&
          at.at.y >= f.y &&
          at.at.x < f.x + f.width &&
          at.at.y < f.y + f.height
        );
      }
      default:
        return false;
    }
  });
}
export interface DriverOptions extends DeviceOptions {
  owner: StartRunner["owner"];
  runner: Runner;
  app?: AppLaunch;
  timeoutMs?: number;
}
export class IosDeviceDriver extends DeviceCommands implements Driver {
  readonly kind = "ios-device" as const;
  readonly capabilities: ReadonlySet<Verb> = new Set<Verb>([
    "open",
    "tap",
    "drag",
    "pinch",
    "type",
    "key",
    "wait",
    "tree",
    "shot",
    "measure",
  ]);
  readonly adopted: boolean;
  private readonly runner: Runner;
  private closed: boolean = false;
  private constructor(o: DriverOptions, adopted: boolean) {
    super(o);
    this.runner = o.runner;
    this.adopted = adopted;
  }
  static async start(o: DriverOptions): Promise<Answer<IosDeviceDriver>> {
    const lease = await authorize(o);
    if (!lease.ok) return lease;
    const r = await o.runner.start({
      ...o,
      lease: lease.value,
      udid: lease.value.device,
      timeoutMs: o.timeoutMs ?? DEFAULT_TIMEOUT_MS.runner,
    });
    if (!r.ok) return r;
    const d = new IosDeviceDriver(o, r.value.adopted);
    if (o.app) {
      const opened = await d.open(o.app);
      if (!opened.ok) {
        await d.close();
        return opened;
      }
    }
    return ok(d);
  }
  protected override async permit(): ReturnType<typeof authorize> {
    return this.closed ? fail("USAGE", "Closed session") : super.permit();
  }
  async authorized(): Promise<boolean> {
    return (await this.permit()).ok;
  }
  async open(to: OpenTarget): Promise<Answer<{ pid?: number }>> {
    const live = await this.permit();
    if (!live.ok) return live;
    if ("url" in to) return fail("USAGE", "Open an app by bundle identifier");
    if (to.args || to.env || to.relaunch) return this.launch(to);
    const r = await this.runner.activate(to.app);
    return r.ok ? ok({}) : r;
  }
  async tree(): Promise<Answer<A11yNode>> {
    const live = await this.permit();
    return live.ok ? this.runner.tree() : live;
  }
  async tap(at: Locator, o?: { holdMs?: number }): Promise<Answer<TapReport>> {
    const live = await this.permit();
    if (!live.ok) return live;
    let p: Point;
    if (at.by === "point") p = at.at;
    else {
      const tree = await this.tree();
      if (!tree.ok) return tree;
      const f = find(flatten(tree.value), at)?.frame;
      if (!f) return fail("TARGET_NOT_FOUND", "No matching visible frame");
      p = { unit: "pt", x: f.x + f.width / 2, y: f.y + f.height / 2 };
    }
    const e = checkPoint(this.kind, p);
    if (e) return err(e);
    const r = await this.runner.tap(p, o?.holdMs);
    return r.ok ? ok({ at: p, landing: "unverified" }) : r;
  }
  async drag(a: Point, b: Point, o?: DragOptions): Promise<Answer<void>> {
    const live = await this.permit();
    if (!live.ok) return live;
    const e = checkPoint(this.kind, a) ?? checkPoint(this.kind, b);
    return e ? err(e) : this.runner.drag(a, b, o);
  }
  async pinch(p: Point, scale: number, o?: { ms?: number }): Promise<Answer<void>> {
    const live = await this.permit();
    if (!live.ok) return live;
    const e = checkPoint(this.kind, p);
    return e ? err(e) : this.runner.pinch(p, scale, o?.ms);
  }
  async type(
    text: string,
    o?: { into?: Locator; replace?: boolean; via?: TypeVia },
  ): Promise<Answer<{ value: string }>> {
    const live = await this.permit();
    if (!live.ok) return live;
    if (o?.via === "set") return fail("USAGE", "Use runner or keys");
    if (o?.into) {
      const r = await this.tap(o.into);
      if (!r.ok) return r;
    }
    const r = await this.runner.typeText(text, o?.replace);
    if (!r.ok) return r;
    if (o?.replace ? r.value !== text : !r.value.endsWith(text))
      return fail("TYPE_MISMATCH", "Field value did not match");
    return ok({ value: r.value });
  }
  async key(name: string): Promise<Answer<void>> {
    const live = await this.permit();
    if (!live.ok) return live;
    return name.toLowerCase() === "home"
      ? this.runner.home()
      : fail("USAGE", "Use key Home or type");
  }
  async shot(name: string = randomUUID()): Promise<Answer<Artifact>> {
    const live = await this.permit();
    if (!live.ok) return live;
    const path = destination(this.options.scratch, name, "png");
    return path.ok
      ? capture(this.options.exec, live.value.device, { kind: "screenshot", dest: path.value })
      : path;
  }
  async measure(
    at: readonly Locator[],
    o?: { expect?: readonly Condition[] },
  ): Promise<Answer<Measurement[]>> {
    const nodes = await this.tree();
    if (!nodes.ok) return nodes;
    const all = flatten(nodes.value),
      results: Measurement[] = [];
    for (const loc of at) {
      if ((loc.by === "point" && checkPoint(this.kind, loc.at)) || loc.by === "css")
        return fail("USAGE", "Use native locators and points");
      const n = find(all, loc);
      results.push({
        of: "locator",
        at: loc,
        found: !!n,
        visible: !!n,
        ...(n?.frame ? { rect: n.frame } : {}),
        ...(n?.name ? { text: n.name } : {}),
      });
    }
    for (const condition of o?.expect ?? []) {
      let met: boolean;
      switch (condition.kind) {
        case "visible":
        case "hidden":
          if (
            (condition.at.by === "point" && checkPoint(this.kind, condition.at.at)) ||
            condition.at.by === "css"
          )
            return fail("USAGE", "Use native locators and points");
          met = !!find(all, condition.at) === (condition.kind === "visible");
          break;
        case "text":
          met = !!find(all, { by: "text", text: condition.text });
          break;
        case "keyboard":
          met = !!find(all, { by: "role", role: "Keyboard" }) === condition.up;
          break;
        case "frontmost": {
          const r = await this.runner.frontmost();
          if (!r.ok) return r;
          met = r.value === condition.app;
          break;
        }
        default:
          return fail("USAGE", "Choose a native condition");
      }
      results.push({ of: "expect", condition, met, last: String(met) });
    }
    return ok(results);
  }
  async wait(
    condition: Condition,
    o?: { timeoutMs?: number },
  ): Promise<Answer<{ elapsedMs: number }>> {
    const timeoutMs = o?.timeoutMs ?? DEFAULT_TIMEOUT_MS[this.kind],
      e = checkTimeout(timeoutMs);
    if (e) return err(e);
    return pollUntil(
      async () => {
        const r = await this.measure([], { expect: [condition] });
        if (!r.ok) return r.error;
        const first = r.value[0];
        return first?.of === "expect" ? first : { met: false };
      },
      { condition, clock: systemClock(), timeoutMs },
    );
  }
  async scroll(): Promise<Answer<never>> {
    return unsupported("scroll", this);
  }
  async logs(): Promise<Answer<never>> {
    return unsupported("logs", this);
  }
  async requests(): Promise<Answer<never>> {
    return unsupported("requests", this);
  }
  async eval(): Promise<Answer<never>> {
    return unsupported("eval", this);
  }
  async trace(): Promise<Answer<never>> {
    return unsupported("trace", this);
  }
  async state(): Promise<SessionState> {
    const live = await this.permit(),
      app = live.ok ? await this.runner.frontmost() : undefined;
    return {
      kind: this.kind,
      closed: this.closed,
      tracing: false,
      marks: { logs: 0, requests: 0 },
      ...(app?.ok ? { app: app.value } : {}),
    };
  }
  async close(): Promise<TeardownReport> {
    if (this.closed) return { items: [], complete: true };
    this.closed = true;
    const complete =
      this.adopted || (await this.runner.stop({ udid: this.options.lease.device })).ok;
    return {
      complete,
      items: [{ what: "runner", outcome: this.adopted ? "kept" : complete ? "stopped" : "failed" }],
    };
  }
}
