import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { type Clock, randomToken, systemClock, systemRandom } from "@keel-kit/base";
import {
  type Artifact,
  type Condition,
  checkTimeout,
  DEFAULT_TIMEOUT_MS,
  type Driver,
  type LogEntry,
  type LogsOptions,
  type MachineConfig,
  type OpenTarget,
  pollUntil,
  type ResourceType,
  type SessionState,
  type TeardownReport,
  unsupported,
  type Verb,
} from "@keel-kit/drive";
import { artifact, destination } from "@keel-kit/drive/node";
import { createRedactor, type Redactor, redactUrl } from "@keel-kit/log/redact";
import { EXEC_EXIT, type Exec, type ExecOutput, type Stopper } from "@keel-kit/proc";
import {
  authorizeLease,
  consentRequired,
  type Lease,
  type LeaseAccess,
} from "@keel-kit/proc/lease";
import { readSession, type Supervisor } from "@keel-kit/proc/supervisor";
import { err, ok } from "@keel-kit/result";
import {
  type Answer,
  appendToList,
  classifyInstall,
  type DeviceSelection,
  fail,
  listDevices,
  resolveDevice,
  shellArg,
  signatureMismatch,
  transport,
} from "./adb.ts";
import { LOG_LIMIT, LogWindow } from "./logs.ts";

export type AndroidOptions = {
  lease: Lease;
  exec: Exec;
  scratch: string;
  device?: DeviceSelection;
  aliases?: MachineConfig["aliases"];
  app?: string;
  clock?: Clock;
} & ({ owner: Supervisor<ResourceType> } | { stateDir: string; session?: string });

export interface GrantReport {
  granted: string[];
  refused: string[];
}
export interface ShellReport {
  code: number;
  out: string;
}
export const SETTINGS_NAMESPACES = ["secure", "global", "system"] as const;
export type SettingsNamespace = (typeof SETTINGS_NAMESPACES)[number];

const packageName = /^[a-zA-Z]\w*(?:\.[a-zA-Z]\w*)+$/;
const sessions = new Map<string, AndroidDriver>();

/** proc drops the supervisor's holder record. The stopper only ends the local session. */
export const androidStopper: Stopper = {
  async stop(id) {
    await sessions.get(id)?.close();
  },
  async isGone(id) {
    return !sessions.has(id);
  },
};

export class AndroidDriver implements Driver {
  readonly kind = "android";
  readonly capabilities: ReadonlySet<Verb> = new Set<Verb>(["open", "key", "wait", "shot", "logs"]);
  private readonly access: LeaseAccess;
  private readonly options: AndroidOptions;
  private readonly clock: Clock;
  private readonly session: string;
  private readonly network: boolean;
  private readonly redactor: Redactor;
  private readonly window = new LogWindow();
  private closed = false;

  private constructor(o: AndroidOptions, access: LeaseAccess, session: string, network: boolean) {
    this.options = o;
    this.access = access;
    this.session = session;
    this.network = network;
    this.clock = o.clock ?? systemClock();
    this.redactor = createRedactor({
      exact: () => [access.lease.device, ...Object.values(o.aliases ?? {})],
    });
  }

  static async start(o: AndroidOptions): Promise<Answer<AndroidDriver>> {
    const owner = "owner" in o ? o.owner : o;
    const { stateDir } = owner,
      session = owner.session ?? randomToken(systemRandom);
    const live = await authorizeLease({ lease: o.lease, stateDir });
    if (!live.ok) return live;
    if ("owner" in o) {
      const record = readSession(stateDir, session);
      if (
        !record ||
        record === "unreadable" ||
        record.record.ownerPid !== live.value.ownerPid ||
        record.supervisor.pid !== o.owner.pid
      )
        return consentRequired();
    }
    const lease = live.value;
    const all = await listDevices(o.exec, lease.device);
    if (!all.ok) return all;
    const selected = resolveDevice(all.value, o.device, o.aliases);
    if (!selected.ok) return selected;
    const d = new AndroidDriver(o, { lease, stateDir }, session, selected.value.network);
    const ready = await d.adb(["get-state"]);
    if (!ready.ok) return ready;
    if (ready.value.code || ready.value.stdout.trim() !== "device")
      return fail(
        "DEVICE_UNREACHABLE",
        "Android device is not ready.",
        d.network ? "Reconnect the wireless device with adb connect." : "Check the USB connection.",
      );
    if (!(await d.authorized())) return consentRequired();
    if (sessions.has(session))
      return fail(
        "PROFILE_LOCKED",
        "Android session already exists.",
        "Choose another session name.",
      );
    sessions.set(session, d);
    try {
      if ("owner" in o)
        await o.owner.claim({
          kind: "resource",
          type: "android-device",
          id: session,
          startedByUs: true,
        });
      if (o.app !== undefined) {
        const opened = await d.open({ app: o.app });
        if (!opened.ok) {
          await d.close();
          return opened;
        }
      }
      return ok(d);
    } catch {
      await d.close();
      return fail(
        "LAUNCH_FAILED",
        "Cannot start the Android session.",
        "Check the supervisor and device lease.",
      );
    }
  }

  async authorized(): Promise<boolean> {
    return !this.closed && (await authorizeLease(this.access)).ok;
  }
  private async adb(
    args: readonly string[],
    timeoutMs: number = DEFAULT_TIMEOUT_MS.android,
  ): Promise<Answer<ExecOutput>> {
    if (this.closed) return fail("USAGE", "Closed Android session.", "Start a new session.");
    const permit = await authorizeLease(this.access);
    if (!permit.ok) return permit;
    const remaining = permit.value.until - this.clock.now();
    if (remaining <= 0 || this.closed) return consentRequired();
    const result = await this.options.exec("adb", ["-s", permit.value.device, ...args], {
      timeoutMs: Math.min(remaining, timeoutMs),
    });
    return transport(result, this.network);
  }
  private clean(text: string): string {
    return this.redactor.text(text.replace(/https?:\/\/[^\s"'<>]+/gi, redactUrl));
  }
  async shell(args: readonly string[]): Promise<Answer<ShellReport>> {
    if (!args[0] || args[0].startsWith("-") || args.some((a) => a.includes("\0")))
      return fail("USAGE", "Expected a shell command.", "Use shell -- CMD ARG...");
    const r = await this.adb(["shell", ...args.map(shellArg)]);
    if (!r.ok) return r;
    const { code, stdout, stderr } = r.value;
    return ok({
      code,
      out: this.clean(stdout + (stderr && stdout && !stdout.endsWith("\n") ? "\n" : "") + stderr),
    });
  }

  async install(apk: string, o: { reinstall?: boolean } = {}): Promise<Answer<void>> {
    if (!apk.trim() || apk.includes("\0")) return fail("USAGE", "Expected an APK path.");
    const file = resolve(apk);
    const put = () => this.adb(["install", "-r", file], DEFAULT_TIMEOUT_MS.server);
    let r = await put();
    if (!r.ok) return r;
    if (o.reinstall && signatureMismatch(r.value.stdout + "\n" + r.value.stderr)) {
      // Never choose a package to uninstall from free-form adb diagnostics.
      const id = await this.options.exec("apkanalyzer", ["manifest", "application-id", file], {
        timeoutMs: DEFAULT_TIMEOUT_MS.android,
      });
      if (id.code === EXEC_EXIT.cannotStart)
        return fail(
          "TOOL_MISSING",
          "Cannot identify the APK.",
          "Put apkanalyzer from Android SDK Command-Line Tools on PATH.",
        );
      const pkg = id.stdout.trim();
      if (id.code || !packageName.test(pkg))
        return fail("LAUNCH_FAILED", "Cannot identify the APK. No app was removed.");
      const removed = await this.adb(["uninstall", pkg], DEFAULT_TIMEOUT_MS.server);
      if (!removed.ok) return removed;
      if (removed.value.code || !/^Success\s*$/m.test(removed.value.stdout))
        return fail("LAUNCH_FAILED", "Uninstall failed.");
      r = await put();
      if (!r.ok) return r;
    }
    const error = classifyInstall(r.value.stdout + "\n" + r.value.stderr);
    if (error) return err(error);
    return r.value.code === 0 && /^Success\s*$/m.test(r.value.stdout)
      ? ok()
      : fail("LAUNCH_FAILED", "APK installation did not report success.");
  }

  async grant(pkg: string, perms: readonly string[]): Promise<Answer<GrantReport>> {
    if (!packageName.test(pkg) || !perms.length || perms.some((p) => !packageName.test(p)))
      return fail("USAGE", "Expected a package and permission names.");
    // pm grant can exit successfully without changing a permission. Read the current user's grants back.
    const current = await this.shell(["am", "get-current-user"]);
    if (!current.ok) return current;
    const user = current.value.out.trim();
    if (current.value.code || !/^\d+$/.test(user))
      return fail("DEVICE_UNREACHABLE", "Cannot identify the active Android user.");
    const requested = new Set(perms);
    const failed = new Set<string>();
    for (const perm of requested) {
      const r = await this.shell(["pm", "grant", "--user", user, pkg, perm]);
      if (!r.ok) return r;
      if (r.value.code || /exception|error|denied/i.test(r.value.out)) failed.add(perm);
    }
    const check = await this.shell(["dumpsys", "package", pkg]);
    if (!check.ok) return check;
    if (check.value.code) return fail("DEVICE_UNREACHABLE", "Cannot verify grants.");
    const granted = new Set<string>();
    let active = false;
    for (const line of check.value.out.split(/\r?\n/)) {
      const header = /^\s*User (\d+):/.exec(line);
      if (header) active = header[1] === user;
      if (!active) continue;
      const name = /^\s*([\w.]+):\s*granted=true\b/.exec(line)?.[1];
      if (name) granted.add(name);
    }
    const report: GrantReport = { granted: [], refused: [] };
    for (const perm of requested)
      (granted.has(perm) && !failed.has(perm) ? report.granted : report.refused).push(perm);
    return ok(report);
  }

  async settingsAppend(
    ns: SettingsNamespace,
    key: string,
    value: string,
  ): Promise<Answer<{ changed: boolean }>> {
    if (
      !SETTINGS_NAMESPACES.includes(ns) ||
      !/^[\w.-]+$/.test(key) ||
      key.startsWith("-") ||
      !value.trim() ||
      /[:\r\n\0]/.test(value)
    )
      return fail("USAGE", "Expected a settings namespace, key and one list entry.");
    const read = await this.adb(["shell", "settings", "get", ns, key]);
    if (!read.ok) return read;
    const old = read.value.stdout.trim();
    if (
      read.value.code ||
      read.value.stderr.trim() ||
      /[\r\n]/.test(old) ||
      /^(?:Error|Exception|SecurityException)/i.test(old)
    )
      return fail("LAUNCH_FAILED", "Cannot read the settings list.");
    const next = appendToList(old, value);
    if (next === old) return ok({ changed: false });
    const write = await this.shell(["settings", "put", ns, key, next]);
    if (!write.ok) return write;
    return write.value.code || write.value.out.trim()
      ? fail("LAUNCH_FAILED", "Cannot update the settings list.")
      : ok({ changed: true });
  }

  async open(to: OpenTarget): Promise<Answer<{ pid?: number }>> {
    if (!("app" in to) || !packageName.test(to.app) || to.args?.length || to.env)
      return fail(
        "USAGE",
        "Expected an Android package.",
        "Use open PACKAGE with a launchable app.",
      );
    // A package-only MAIN intent may resolve in the package manager yet fail to start.
    const activity = await this.shell([
      "cmd",
      "package",
      "resolve-activity",
      "--brief",
      "-a",
      "android.intent.action.MAIN",
      "-c",
      "android.intent.category.LAUNCHER",
      "-p",
      to.app,
    ]);
    if (!activity.ok) return activity;
    const component = activity.value.out.trim().split(/\r?\n/).at(-1);
    if (
      activity.value.code ||
      !component?.startsWith(to.app + "/") ||
      !/^[\w.]+\/[\w.$]+$/.test(component)
    )
      return fail(
        "LAUNCH_FAILED",
        "No launcher activity found.",
        "Check the installed package and its launcher activity.",
      );
    const r = await this.shell([
      "am",
      "start",
      "-W",
      ...(to.relaunch ? ["-S"] : []),
      "-n",
      component,
    ]);
    if (!r.ok) return r;
    return r.value.code || !/^Status:\s*ok\s*$/im.test(r.value.out)
      ? fail(
          "LAUNCH_FAILED",
          "Cannot launch the app.",
          "Check that the package has a launcher activity.",
        )
      : ok({});
  }
  async key(name: string): Promise<Answer<void>> {
    if (!/^[a-zA-Z0-9_]+$/.test(name)) return fail("USAGE", "Expected an Android key code.");
    const r = await this.shell(["input", "keyevent", name.toUpperCase()]);
    if (!r.ok) return r;
    return r.value.code || /error|exception|unknown/i.test(r.value.out)
      ? fail("LAUNCH_FAILED", "Key event failed.")
      : ok();
  }
  private async frontmost(): Promise<Answer<string | undefined>> {
    const r = await this.shell(["dumpsys", "activity", "activities"]);
    if (!r.ok) return r;
    if (r.value.code) return fail("DEVICE_UNREACHABLE", "Cannot read foreground activity.");
    return ok(
      /(?:topResumedActivity|mResumedActivity|ResumedActivity)\s*[:=][^\n]*?\s([\w.]+)\//.exec(
        r.value.out,
      )?.[1],
    );
  }
  async wait(
    condition: Condition,
    o?: { timeoutMs?: number },
  ): Promise<Answer<{ elapsedMs: number }>> {
    const timeoutMs = o?.timeoutMs ?? DEFAULT_TIMEOUT_MS.android;
    const error = checkTimeout(timeoutMs);
    if (error) return err(error);
    if (condition.kind !== "frontmost" || !packageName.test(condition.app))
      return fail("USAGE", "Android waits for a foreground app.", "Use wait frontmost=PACKAGE.");
    return pollUntil(
      async () => {
        const r = await this.frontmost();
        return r.ok
          ? { met: r.value === condition.app, last: r.value ?? "no resumed activity" }
          : r.error;
      },
      { condition, timeoutMs, clock: this.clock, redactor: this.redactor },
    );
  }
  async shot(name: string = "shot-" + randomToken(systemRandom)): Promise<Answer<Artifact>> {
    const path = destination(this.options.scratch, name, "png");
    if (!path.ok) return path;
    // Exec is UTF-8. Encode on the device, with no intermediate file on the device.
    const r = await this.adb(["shell", "screencap -p | base64"]);
    if (!r.ok) return r;
    const bytes = Buffer.from(r.value.stdout, "base64");
    if (
      r.value.code ||
      !bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) ||
      !bytes.subarray(-8).equals(Buffer.from("49454e44ae426082", "hex"))
    )
      return fail(
        "LAUNCH_FAILED",
        "Incomplete Android screenshot.",
        "Check screencap and base64 on the device.",
      );
    try {
      writeFileSync(path.value, bytes, { flag: "wx", mode: 0o600 });
    } catch {
      return fail(
        "LAUNCH_FAILED",
        "Cannot write the screenshot.",
        "Check scratch permissions and choose a fresh name.",
      );
    }
    return artifact(path.value, "screenshot", "image/png");
  }
  async logs(o: LogsOptions = {}): Promise<Answer<LogEntry[]>> {
    const r = await this.adb(["logcat", "-t", String(LOG_LIMIT), "-v", "epoch"]);
    if (!r.ok) return r;
    return r.value.code
      ? fail("DEVICE_UNREACHABLE", "Cannot read logcat.")
      : ok(this.window.read(this.clean(r.value.stdout), o));
  }
  async state(): Promise<SessionState> {
    const app = await this.frontmost();
    return {
      kind: this.kind,
      closed: this.closed,
      tracing: false,
      marks: { logs: this.window.mark, requests: 0 },
      ...(app.ok && app.value ? { app: app.value } : {}),
    };
  }
  async close(): Promise<TeardownReport> {
    if (this.closed) return { items: [], complete: true };
    this.closed = true;
    sessions.delete(this.session);
    return { items: [{ what: "Android session", outcome: "stopped" }], complete: true };
  }
  tap: Driver["tap"] = async () => unsupported("tap", this);
  drag: Driver["drag"] = async () => unsupported("drag", this);
  pinch: Driver["pinch"] = async () => unsupported("pinch", this);
  type: Driver["type"] = async () => unsupported("type", this);
  scroll: Driver["scroll"] = async () => unsupported("scroll", this);
  tree: Driver["tree"] = async () => unsupported("tree", this);
  measure: Driver["measure"] = async () => unsupported("measure", this);
  requests: Driver["requests"] = async () => unsupported("requests", this);
  eval: Driver["eval"] = async () => unsupported("eval", this);
  trace: Driver["trace"] = async () => unsupported("trace", this);
}
