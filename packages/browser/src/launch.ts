import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve, win32 } from "node:path";
import { type Clock, type Random, randomToken, systemClock, systemRandom } from "@keel-kit/base";
import { ensurePrivateDir } from "@keel-kit/base/paths";
import type { ResourcePool } from "@keel-kit/base/pool";
import { DEFAULT_TIMEOUT_MS, type DriveFailure, DriveFailures } from "@keel-kit/drive";
import { describeHolder, type LockHandle, tryAcquire } from "@keel-kit/file-lock";
import type { Logger } from "@keel-kit/log";
import { type Exec, readProcs } from "@keel-kit/proc";
import { freePort } from "@keel-kit/proc/service";
import { err, ok, type Result } from "@keel-kit/result";
import {
  type Browser,
  type BrowserContext,
  type BrowserType,
  chromium,
  type Page,
  type Worker,
} from "playwright-core";
import { z } from "zod";
import { type Recorder, record } from "./capture.ts";
import { fail } from "./errors.ts";

export type Channel = "chromium" | "chrome" | "msedge";
export type Engine = Pick<BrowserType, "launch" | "launchPersistentContext" | "connectOverCDP">;
export interface InstallReport {
  available: Channel[];
  paths: Partial<Record<Channel, string>>;
}
export async function probeInstall(o: {
  platform: string;
  env: Record<string, string>;
  exists(p: string): boolean;
}): Promise<InstallReport> {
  const paths: InstallReport["paths"] = {};
  const roots = [o.env.PROGRAMFILES, o.env["PROGRAMFILES(X86)"], o.env.LOCALAPPDATA].filter(
    (v): v is string => !!v,
  );
  const managed = chromium.executablePath();
  const candidates: Record<Channel, string[]> = {
    chromium: [managed],
    chrome:
      o.platform === "darwin"
        ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]
        : o.platform === "win32"
          ? roots.map((r) => win32.join(r, "Google/Chrome/Application/chrome.exe"))
          : ["/opt/google/chrome/chrome"],
    msedge:
      o.platform === "darwin"
        ? ["/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"]
        : o.platform === "win32"
          ? roots.map((r) => win32.join(r, "Microsoft/Edge/Application/msedge.exe"))
          : ["/opt/microsoft/msedge/msedge"],
  };
  const available: Channel[] = [];
  for (const key of ["chromium", "chrome", "msedge"] as const) {
    const found = candidates[key].find((p) => o.exists(p));
    if (found) {
      available.push(key);
      paths[key] = found;
    }
  }
  return { paths, available };
}
export function resolveChannel(
  requested: Channel | undefined,
  available: readonly Channel[],
  prefer: readonly Channel[] = ["chromium"],
): Result<Channel, DriveFailure> {
  const selected = requested ?? prefer.find((c) => available.includes(c)) ?? "chromium";
  if (available.includes(selected)) return ok(selected);
  return fail(
    selected === "chromium" ? "BROWSER_MISSING" : "CHANNEL_MISSING",
    selected + " is unavailable",
    "Install the requested browser channel",
  );
}
export interface Preset {
  viewport: { width: number; height: number };
  isMobile: boolean;
  hasTouch: boolean;
}
const size = (width: number, height: number, mobile = false): Preset => ({
  viewport: { width, height },
  isMobile: mobile,
  hasTouch: mobile,
});
export type PresetName = "desktop" | "laptop" | "tablet" | "phone" | "phone-small";
export const PRESETS: Readonly<Record<PresetName, Preset>> = {
  desktop: size(1920, 1080),
  laptop: size(1366, 768),
  tablet: size(768, 1024, true),
  phone: size(390, 844, true),
  "phone-small": size(320, 568, true),
};
export type Switch = "autoplay" | "mute" | "offline-except-loopback";
const switches: Record<Switch, string> = {
  autoplay: "--autoplay-policy=no-user-gesture-required",
  mute: "--mute-audio",
  "offline-except-loopback":
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1, EXCLUDE [::1]",
};
export interface LaunchOptions {
  engine?: Engine;
  channel?: Channel;
  prefer?: readonly Channel[];
  headed?: boolean;
  preset?: PresetName;
  colorScheme?: "light" | "dark";
  reducedMotion?: boolean;
  locale?: string;
  timezoneId?: string;
  switches?: readonly Switch[];
  extensions?: readonly string[];
  downloads?: { dir: string };
  cdpPort?: number | "auto";
  env: Record<string, string>;
  logger?: Logger;
  clock?: Clock;
  random?: Random;
}
export interface BrowserSession {
  context: BrowserContext;
  page: Page;
  recorder: Recorder;
  owned: boolean;
  readonly closeFailed?: boolean;
  cdpEndpoint?: string;
  extensionIds: Record<string, string>;
  findPage(match: (url: string) => boolean): Page | undefined;
  close(): Promise<void>;
}
export function hasGuiSession(env: Record<string, string>): boolean {
  return Boolean(
    env.DISPLAY ||
      env.WAYLAND_DISPLAY ||
      env.SESSIONNAME ||
      env.__CFBundleIdentifier ||
      (env.TERM_PROGRAM && !env.SSH_CONNECTION),
  );
}
export function switchArgs(list: readonly Switch[]): string[] {
  return [...new Set(list)].map((s) => switches[s]);
}

async function options(o: LaunchOptions) {
  if (o.headed && !hasGuiSession(o.env))
    return fail("DISPLAY_UNAVAILABLE", "No graphical session", "Use headless launch");
  const channel = resolveChannel(
    o.channel,
    o.engine
      ? [o.channel ?? o.prefer?.[0] ?? "chromium"]
      : (await probeInstall({ platform: process.platform, env: o.env, exists: existsSync }))
          .available,
    o.prefer,
  );
  if (!channel.ok) return channel;
  const args = switchArgs(o.switches ?? []);
  if (args.some((a) => typeof a !== "string")) return fail("USAGE", "Unknown browser switch");
  if (o.extensions?.length) {
    if (
      channel.value !== "chromium" ||
      o.extensions.some((d) => !d || realpathSync(d).includes(","))
    )
      return fail("USAGE", "Extensions require Chromium and plain directory paths");
    const dirs = o.extensions.map((d) => realpathSync(d)).join(",");
    args.push("--disable-extensions-except=" + dirs, "--load-extension=" + dirs);
  }
  const port = o.cdpPort === "auto" ? await freePort() : o.cdpPort;
  if (port !== undefined) {
    if (!Number.isInteger(port) || port < 1 || port > 65535)
      return fail("USAGE", "Invalid debugging port");
    args.push("--remote-debugging-port=" + port);
  }
  const env = { ...o.env };
  delete env.DEBUG;
  delete env.PWDEBUG;
  return ok({
    port,
    launch: {
      args,
      env,
      channel: channel.value,
      headless: !o.headed,
      ...(o.downloads ? { downloadsPath: resolve(o.downloads.dir) } : {}),
    },
    context: {
      ...PRESETS[o.preset ?? "desktop"],
      acceptDownloads: !!o.downloads,
      ...(o.colorScheme ? { colorScheme: o.colorScheme } : {}),
      ...(o.locale ? { locale: o.locale } : {}),
      ...(o.timezoneId ? { timezoneId: o.timezoneId } : {}),
      reducedMotion: o.reducedMotion ? ("reduce" as const) : ("no-preference" as const),
    },
  });
}

const locks = new WeakMap<LockHandle, string>();
export function lockProfile(
  dir: string,
  o: { label?: string; clock?: Clock; random?: Random } = {},
): Result<LockHandle, DriveFailure> {
  if (!dir || resolve(dir) === resolve("/") || !ensurePrivateDir(resolve(dir)).ok)
    return fail("USAGE", "Profile needs a writable directory");
  let path: string;
  try {
    path = realpathSync(dir);
  } catch {
    return fail("USAGE", "Profile directory disappeared");
  }
  const lock = tryAcquire({ ...o, path: join(path, ".browser-lock"), liveness: { mode: "pid" } });
  if (!lock.ok) {
    if (lock.error.kind !== "contended") return fail("USAGE", "Cannot create the profile lock");
    const holder = lock.error.holder ? describeHolder(lock.error.holder) : "unknown holder";
    return err(
      DriveFailures.make("PROFILE_LOCKED", "Profile is unavailable", {
        hint: "Choose another profile or wait for release",
        details: { holder },
      }),
    );
  }
  locks.set(lock.value, path);
  return lock;
}

export async function killStragglers(
  dir: string,
  deps: { exec: Exec; clock: Clock },
): Promise<number> {
  if (!dir || resolve(dir) === "/") return 0;
  const flag = "--user-data-dir=" + resolve(dir);
  let count = 0;
  for (const p of await readProcs(deps.exec)) {
    if (
      p.pid <= 1 ||
      p.pgid !== p.pid ||
      !/^(?:[^\n]*\/)?(?:google chrome(?: for testing)?|chrome|chromium|msedge|microsoft edge)(?:\.exe)?\s+--/i.test(
        p.cmd,
      )
    )
      continue;
    // ps flattens argv. Refuse ambiguous boundaries and recheck identity before signalling.
    const args = p.cmd.split(/\s+(?=--)/);
    if (
      !args.includes(flag) ||
      args.filter((a) => a.startsWith("--user-data-dir=")).length !== 1 ||
      args.some((a) => a.startsWith("--type="))
    )
      continue;
    if (!(await readProcs(deps.exec)).some((q) => q.pid === p.pid && q.cmd === p.cmd)) continue;
    if (
      (await deps.exec("kill", ["-TERM", String(p.pid)], { timeoutMs: DEFAULT_TIMEOUT_MS.web }))
        .code === 0
    )
      count++;
  }
  return count;
}

const manifest = z.object({
  name: z.string(),
  background: z.object({ service_worker: z.string() }),
});
async function extensions(ctx: BrowserContext, dirs: readonly string[]) {
  const ids: Record<string, string> = {};
  for (const dir of dirs) {
    const {
      name,
      background: { service_worker: path },
    } = manifest.parse(JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")));
    const matches = async (w: Worker) =>
      w.url().startsWith("chrome-extension://") &&
      new URL(w.url()).pathname === "/" + path &&
      (await w.evaluate(() => Reflect.get(globalThis, "chrome").runtime.getManifest().name)) ===
        name;
    let worker: Worker | undefined;
    for (const w of ctx.serviceWorkers())
      if (await matches(w)) {
        worker = w;
        break;
      }
    worker ??= await ctx.waitForEvent("serviceworker", {
      predicate: matches,
      timeout: DEFAULT_TIMEOUT_MS.web,
    });
    ids[dir] = new URL(worker.url()).hostname;
  }
  return ids;
}
function session(
  page: Page,
  owned: boolean,
  stop: () => Promise<void>,
  extensionIds: Record<string, string>,
  clock: Clock,
  cdpEndpoint?: string,
): BrowserSession {
  const context = page.context();
  const recorder = record(context, { clock });
  let closing: Promise<void> | undefined;
  let closeFailed = false;
  return {
    context,
    page,
    owned,
    extensionIds,
    recorder,
    get closeFailed() {
      return closeFailed;
    },
    ...(cdpEndpoint ? { cdpEndpoint } : {}),
    findPage: (match) => context.pages().find((p) => match(p.url())),
    close() {
      recorder.stop();
      closing ??= stop().catch(() => {
        closeFailed = true;
      });
      return closing;
    },
  };
}

async function start(
  o: LaunchOptions,
  profile?: { dir: string; lock: LockHandle },
): Promise<Result<BrowserSession, DriveFailure>> {
  let close: (() => Promise<void>) | undefined;
  let success = false,
    claimed = false;
  try {
    if (profile) {
      if (locks.get(profile.lock) !== realpathSync(profile.dir) || !profile.lock.heartbeat())
        return fail("PROFILE_LOCKED", "A live lock for this profile is required");
      locks.delete(profile.lock);
      claimed = true;
    }
    const opts = await options(o);
    if (!opts.ok) return opts;
    const { launch: settings, context, port } = opts.value;
    const engine = o.engine ?? chromium;
    let ctx: BrowserContext;
    if (profile || o.extensions?.length || o.downloads) {
      ctx = await engine.launchPersistentContext(profile?.dir ?? "", { ...settings, ...context });
      close = () => ctx.close();
    } else {
      const browser = await engine.launch(settings);
      close = () => browser.close();
      ctx = await browser.newContext(context);
    }
    const ids = await extensions(ctx, o.extensions ?? []);
    const page = ctx.pages()[0] ?? (await ctx.newPage());
    const result = session(
      page,
      true,
      async () => {
        try {
          await close?.();
        } finally {
          profile?.lock.release();
        }
      },
      ids,
      o.clock ?? systemClock,
      port ? "http://127.0.0.1:" + port : undefined,
    );
    success = true;
    return ok(result);
  } catch (e) {
    o.logger?.warn("browser.launch_failed");
    return /SingletonLock|ProcessSingleton/.test(String(e))
      ? fail("PROFILE_LOCKED", "Profile already in use")
      : fail(
          "LAUNCH_FAILED",
          "Browser launch failed",
          "Check process permissions, the channel, profile and extension paths",
        );
  } finally {
    if (!success) {
      await close?.().catch(() => {});
      if (profile && claimed) profile.lock.release();
    }
  }
}
export function launch(o: LaunchOptions): Promise<Result<BrowserSession, DriveFailure>> {
  return start(o);
}
export function launchProfile(
  dir: string,
  o: LaunchOptions & { lock: LockHandle },
): Promise<Result<BrowserSession, DriveFailure>> {
  return start(o, { dir, lock: o.lock });
}
export async function attach(
  endpoint: string,
  o: { engine?: Engine; timeoutMs: number; pick?: (p: Page) => boolean; clock?: Clock },
): Promise<Result<BrowserSession, DriveFailure>> {
  if (!Number.isFinite(o.timeoutMs) || o.timeoutMs <= 0)
    return fail("USAGE", "Attach requires a positive timeout");
  let browser: Browser | undefined;
  try {
    // On a CDP connection Playwright's Browser.close disconnects this client only.
    const connection = await (o.engine ?? chromium).connectOverCDP(endpoint, {
      timeout: o.timeoutMs,
      noDefaults: true,
    });
    browser = connection;
    const page = connection
      .contexts()
      .flatMap((c) => c.pages())
      .find(o.pick ?? (() => true));
    if (page)
      return ok(
        session(page, false, () => connection.close(), {}, o.clock ?? systemClock, endpoint),
      );
  } catch {
    /* report without endpoint or protocol data */
  }
  await browser?.close().catch(() => {});
  return fail(
    "ATTACH_FAILED",
    "No matching page on this connection",
    "Check the endpoint and page selection",
  );
}
export async function extensionPage(
  s: BrowserSession,
  extensionDir: string,
  path: string,
): Promise<Result<Page, DriveFailure>> {
  const id = s.extensionIds[extensionDir];
  if (!id) return fail("TARGET_NOT_FOUND", "Extension is unavailable");
  let page: Page | undefined;
  try {
    const url = new URL(path, "chrome-extension://" + id + "/");
    if (url.protocol !== "chrome-extension:" || url.host !== id)
      return fail("USAGE", "Expected an extension path");
    page = await s.context.newPage();
    await page.goto(url.href);
    return ok(page);
  } catch {
    await page?.close().catch(() => {});
    return fail("TARGET_NOT_FOUND", "Extension page did not open");
  }
}
export interface SharedBrowser {
  /** Stop handing out a wedged instance before awaiting its close. */
  retire?(instance: Browser): Promise<void>;
  get(): Promise<Result<Browser, DriveFailure>>;
  close(): Promise<void>;
}
export function sharedBrowser(o: LaunchOptions & { pool: ResourcePool<Browser> }): SharedBrowser {
  const prefix = randomToken(o.random ?? systemRandom);
  let generation = 0;
  const groups = new WeakMap<Browser, string>();
  const current = () => prefix + "-" + generation;
  let closed = false;
  return {
    async get() {
      if (closed || o.extensions?.length || o.downloads)
        return fail("USAGE", "Shared browser requires an open pool and no profile");
      try {
        const opts = await options(o);
        if (!opts.ok) return opts;
        if (closed) return fail("USAGE", "Browser pool closed");
        const key = current();
        return await o.pool.use(
          {
            key,
            group: key,
            isStale: (b) => !b.isConnected(),
            mint: () => (o.engine ?? chromium).launch(opts.value.launch),
          },
          async (b) => {
            if (key !== current()) return fail("LAUNCH_FAILED", "Browser retired");
            groups.set(b, key);
            return ok(b);
          },
        );
      } catch {
        return fail("LAUNCH_FAILED", "Shared browser launch failed");
      }
    },
    async retire(instance) {
      const key = groups.get(instance);
      if (key !== current()) return;
      generation++;
      await o.pool.closeGroup(key);
    },
    async close() {
      closed = true;
      const key = current();
      await o.pool.closeGroup(key);
    },
  };
}
