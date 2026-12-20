import {
  type Cancel,
  type Clock,
  every,
  type FetchLike,
  randomToken,
  systemRandom,
  withTimeout,
} from "@keel-kit/base";
import { browserStorage, displayMode, tabId } from "@keel-kit/device/web";
import { BUILD_META_NAME } from "@keel-kit/lifecycle/build";
import type { PushPayload, presenceReportSchema } from "@keel-kit/push";
import { err, ok, type Result } from "@keel-kit/result";
import { z } from "zod";
import {
  type ActivateFailure,
  ActivateFailures,
  type BadgeFailure,
  BadgeFailures,
  type InstallPromptHandle,
  type InstallState,
  installState,
  type PushApi,
  type PushController,
  type PushState,
  type Updater,
  type UpdateSource,
} from "./index.ts";
import { ACTIVATE, IDENTITY, NAVIGATE } from "./protocol.ts";

function observable<T>(initial: T) {
  let state = initial;
  const subs = new Set<() => void>();
  return {
    state: () => state,
    subscribe(cb: () => void) {
      subs.add(cb);
      return () => subs.delete(cb);
    },
    set(value: T) {
      if (value !== state) {
        state = value;
        for (const cb of subs) cb();
      }
    },
  };
}
interface InstallEvent extends Event {
  prompt(): Promise<unknown>;
  userChoice: Promise<{ outcome: string }>;
}
export function captureInstallPrompt(o: {
  win?: Window;
  storage: KeyValueStorage | null;
}): InstallPromptHandle {
  const win = o.win ?? window;
  let deferred: InstallEvent | undefined,
    dismissed = o.storage?.get("install") === "dismissed",
    installed = false;
  const store = observable<InstallState>("unsupported");
  function refresh() {
    store.set(
      installed
        ? "installed"
        : installState({ ...displayMode(win), deferredPrompt: !!deferred, dismissed }),
    );
  }
  function capture(e: Event) {
    e.preventDefault();
    if (isInstallEvent(e)) deferred = e;
    refresh();
  }
  function done() {
    deferred = undefined;
    installed = true;
    o.storage?.remove("install");
    refresh();
  }
  function dismiss() {
    dismissed = true;
    o.storage?.set("install", "dismissed");
    refresh();
  }
  refresh();
  win.addEventListener("beforeinstallprompt", capture);
  win.addEventListener("appinstalled", done);
  return {
    ...store,
    dismiss,
    async prompt() {
      const event = deferred;
      if (!event) return;
      deferred = undefined;
      try {
        await event.prompt();
        if ((await event.userChoice).outcome === "dismissed") dismiss();
      } catch {
        dismiss();
      }
      refresh();
    },
    dispose() {
      win.removeEventListener("beforeinstallprompt", capture);
      win.removeEventListener("appinstalled", done);
    },
  };
}
function currentBuild(doc: Document) {
  return doc.querySelector('meta[name="' + BUILD_META_NAME + '"]')?.getAttribute("content") ?? "";
}
export function versionPollSource(o: {
  url: string;
  fetch: FetchLike;
  current?: string;
}): UpdateSource {
  const current = o.current ?? currentBuild(document);
  let available: string | undefined;
  return {
    current,
    async check() {
      const r = await o.fetch(o.url, { cache: "no-store" });
      if (!r.ok) return undefined;
      const text = await r.text();
      let value: unknown;
      try {
        value = JSON.parse(text);
      } catch {
        value = text.trim();
      }
      const build =
        typeof value === "string"
          ? value
          : z.object({ commit: z.string() }).safeParse(value).data?.commit;
      available = build && build !== current ? build : undefined;
      return available;
    },
    async activate(target) {
      return target === available
        ? ok()
        : err(ActivateFailures.make("gone", "Build no longer available"));
    },
  };
}
type WorkerHandle = EventTarget & Pick<ServiceWorker, "state" | "postMessage">;
interface WorkerRegistration {
  readonly waiting: WorkerHandle | null;
  readonly installing: WorkerHandle | null;
  update(): Promise<unknown>;
}
export interface WorkerContainer extends EventTarget {
  readonly controller: WorkerHandle | null;
  register(scriptURL: string, options: RegistrationOptions): Promise<WorkerRegistration>;
}
export interface WorkerOptions {
  scriptUrl: string;
  clock: Clock;
  activateTimeoutMs?: number;
  current?: string;
  container?: WorkerContainer;
}
const failed = (kind: ActivateFailure["kind"]) => err(ActivateFailures.make(kind, kind));
export function workerUpdateSource(o: WorkerOptions): UpdateSource {
  const current = o.current ?? currentBuild(document),
    container = o.container ?? navigator.serviceWorker;
  const deadline = o.activateTimeoutMs ?? 15000;
  let registration: WorkerRegistration | undefined;
  function identify(worker: WorkerHandle): Promise<string | undefined> {
    return new Promise((resolve) => {
      const channel = new MessageChannel();
      function finish(build?: string) {
        cancel();
        channel.port1.close();
        resolve(build);
      }
      const cancel = o.clock.setTimeout(() => finish(), deadline);
      channel.port1.addEventListener(
        "message",
        (e) => finish(typeof e.data === "string" ? e.data : undefined),
        { once: true },
      );
      channel.port1.start();
      try {
        worker.postMessage({ type: IDENTITY }, [channel.port2]);
      } catch {
        finish();
      }
    });
  }
  async function waitForInstall(worker: WorkerHandle) {
    await new Promise<void>((resolve) => {
      function finish() {
        cancel();
        worker?.removeEventListener("statechange", changed);
        resolve();
      }
      function changed() {
        if (worker.state !== "installing") finish();
      }
      const cancel = o.clock.setTimeout(finish, deadline);
      worker.addEventListener("statechange", changed);
      changed();
    });
  }
  async function check() {
    if (!container || (!o.container && !navigator.onLine)) return undefined;
    // A disconnected register/update may stay pending across the next online event.
    const registrationResult = await withTimeout(
      registration
        ? registration.update().then(
            () => registration,
            () => registration,
          )
        : container
            .register(o.scriptUrl, { type: "module", updateViaCache: "none" })
            .catch(() => undefined),
      deadline,
      { clock: o.clock },
    );
    if (!registrationResult.ok || !registrationResult.value) return undefined;
    registration = registrationResult.value;
    if (registration.installing) await waitForInstall(registration.installing);
    const worker = registration.waiting ?? container.controller;
    if (!worker) return undefined;
    const build = await identify(worker);
    if (build === current && registration.waiting === worker)
      worker.postMessage({ type: ACTIVATE, target: current }, []);
    return build === current ? undefined : build;
  }
  async function activate(target: string): Promise<Result<void, ActivateFailure>> {
    const worker = registration?.waiting ?? container.controller;
    if (!worker) return failed("gone");
    if (worker.state === "redundant") return failed("redundant");
    if ((await identify(worker)) !== target) return failed("gone");
    if (container.controller === worker) return ok();
    return new Promise((resolve) => {
      function finish(value: Result<void, ActivateFailure>) {
        cancel();
        worker?.removeEventListener("statechange", changed);
        container.removeEventListener("controllerchange", changed);
        resolve(value);
      }
      function changed() {
        if (worker?.state === "redundant") finish(failed("redundant"));
        else if (container.controller === worker) finish(ok());
        else if (container.controller && container.controller !== before) finish(failed("gone"));
      }
      const before = container.controller,
        cancel = o.clock.setTimeout(() => finish(failed("timeout")), deadline);
      worker.addEventListener("statechange", changed);
      container.addEventListener("controllerchange", changed);
      try {
        worker.postMessage({ type: ACTIVATE, target }, []);
        changed();
      } catch {
        finish(failed("gone"));
      }
    });
  }
  return { current, check, activate };
}
export function armUpdateTriggers(
  u: Updater,
  o: { win?: Window; clock: Clock; intervalMs: number },
): Cancel {
  const win = o.win ?? window;
  const visibility = () => void u.trigger(win.document.hidden ? "hidden" : "visible");
  const focus = () => void u.trigger("focus"),
    navigate = () => void u.trigger("navigation"),
    chunk = () => u.onChunkError();
  const stop = every(o.clock, o.intervalMs, () => u.trigger("interval"));
  win.document.addEventListener("visibilitychange", visibility);
  win.addEventListener("focus", focus);
  win.addEventListener("online", focus);
  win.addEventListener("popstate", navigate);
  win.addEventListener("vite:preloadError", chunk);
  void u.trigger("startup");
  return () => {
    stop();
    win.document.removeEventListener("visibilitychange", visibility);
    win.removeEventListener("focus", focus);
    win.removeEventListener("online", focus);
    win.removeEventListener("popstate", navigate);
    win.removeEventListener("vite:preloadError", chunk);
  };
}
export function createPush(o: {
  api: PushApi;
  storage: KeyValueStorage | null;
  win?: Window;
}): PushController {
  const win = o.win ?? window,
    mode = displayMode(win),
    sw = win.navigator.serviceWorker;
  const notifications: typeof Notification | undefined = Reflect.get(win, "Notification");
  const unsupported: PushState | undefined =
    mode.ios && !mode.standalone
      ? "needs-install"
      : !sw || !notifications || !("PushManager" in win)
        ? "unsupported"
        : undefined;
  const store = observable<PushState>(unsupported ?? "default");
  let revision = 0;
  async function sync(action: "enable" | "disable" | "refresh") {
    if (unsupported || !notifications) return;
    const token = ++revision;
    function set(state: PushState) {
      if (token === revision) store.set(state);
    }
    try {
      if (action !== "disable") {
        const permission =
          action === "enable" ? await notifications.requestPermission() : notifications.permission;
        if (permission === "denied") {
          set("denied");
          return;
        }
        if (action === "enable" && permission !== "granted") {
          set("default");
          return;
        }
      }
      const manager = (await sw.ready).pushManager;
      const existing = await manager.getSubscription();
      if (action === "disable") {
        if (existing) {
          await o.api.unregister(existing.endpoint);
          await existing.unsubscribe();
        }
        set("default");
        return;
      }
      const key = await o.api.vapidKey();
      if (!key) {
        set("unconfigured");
        return;
      }
      if (action === "refresh") {
        set(existing ? "subscribed" : "default");
        return;
      }
      const sub =
        existing ?? (await manager.subscribe({ userVisibleOnly: true, applicationServerKey: key }));
      const id = o.storage?.get("device") ?? randomToken(systemRandom, 16);
      o.storage?.set("device", id);
      const r = await o.api.register(sub.toJSON(), id);
      set(r.ok ? "subscribed" : "failed");
    } catch {
      set("failed");
    }
  }
  void sync("refresh");
  return {
    ...store,
    enable: () => sync("enable"),
    disable: () => sync("disable"),
    refresh: () => sync("refresh"),
  };
}
function hasStorage(win: object): win is Pick<Window, "sessionStorage" | "localStorage"> {
  return "sessionStorage" in win && "localStorage" in win;
}
type Report = z.infer<typeof presenceReportSchema>;
export function createPresenceReporter(o: {
  post(r: Report, options: { keepalive: boolean }): Promise<void>;
  clock: Clock;
  beatMs?: number;
  win?: EventTarget & { document: EventTarget & Pick<Document, "hidden"> } & Partial<
      Pick<Window, "localStorage" | "sessionStorage">
    >;
  tab?: string;
}): Cancel {
  const win = o.win ?? window,
    session = hasStorage(win) ? browserStorage("session", win) : null;
  const tab = o.tab ?? (session ? tabId(session, systemRandom) : randomToken(systemRandom, 16));
  let active = true;
  function report(visible: boolean, keepalive = false) {
    void o.post({ tab, visible }, { keepalive }).catch(() => undefined);
  }
  function visibility() {
    report(active && !win.document.hidden);
  }
  function hide() {
    active = false;
    report(false, true);
  }
  function show() {
    active = true;
    visibility();
  }
  const stop = every(o.clock, o.beatMs ?? 20000, () => {
    if (active && !win.document.hidden) report(true);
  });
  win.document.addEventListener("visibilitychange", visibility);
  win.addEventListener("pagehide", hide);
  win.addEventListener("pageshow", show);
  visibility();
  return () => {
    stop();
    win.document.removeEventListener("visibilitychange", visibility);
    win.removeEventListener("pagehide", hide);
    win.removeEventListener("pageshow", show);
    if (active) hide();
  };
}
export function onNotificationNavigate(
  go: (path: string, action?: string, data?: PushPayload["data"]) => void,
  container: ServiceWorkerContainer = navigator.serviceWorker,
): Cancel {
  function receive(e: MessageEvent) {
    const m = z
      .object({
        type: z.literal(NAVIGATE),
        path: z.string(),
        action: z.string().optional(),
        data: z.record(z.string(), z.string()).optional(),
      })
      .safeParse(e.data);
    if (
      m.success &&
      m.data.path.startsWith("/") &&
      new URL(m.data.path, location.href).origin === location.origin
    )
      go(m.data.path, m.data.action, m.data.data);
  }
  container.addEventListener("message", receive);
  return () => container.removeEventListener("message", receive);
}
export async function setBadge(count: number): Promise<Result<void, BadgeFailure>> {
  try {
    if (count > 0) await navigator.setAppBadge(count);
    else await navigator.clearAppBadge();
    return ok();
  } catch {
    return err(BadgeFailures.make("unsupported", "Badge unavailable"));
  }
}

import type { KeyValueStorage } from "@keel-kit/device";

function isInstallEvent(e: Event): e is InstallEvent {
  return "prompt" in e && typeof e.prompt === "function" && "userChoice" in e;
}

export { guardReload } from "./reload-guard.ts";
