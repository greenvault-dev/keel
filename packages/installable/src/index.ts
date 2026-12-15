import type { Cancel, Clock } from "@keel-kit/base";
import type { DisplayMode, KeyValueStorage } from "@keel-kit/device";
import type { Result } from "@keel-kit/result";
export const UPDATE_POLICIES = ["prompt", "at-safe-moment"] as const;
export const UPDATE_TRIGGERS = [
  "startup",
  "visible",
  "focus",
  "interval",
  "navigation",
  "hidden",
] as const;
export interface ReloadHolds {
  hold(reason: string): Cancel;
  reasons(): readonly string[];
  subscribe(cb: () => void): Cancel;
}
export const ActivateFailures: Failures<{ gone: {}; timeout: {}; redundant: {} }> = defineFailures({
  gone: z.object({}),
  timeout: z.object({}),
  redundant: z.object({}),
});
export type ActivateFailure = FailureOf<typeof ActivateFailures>;
export interface UpdateSource {
  readonly current: string;
  check(): Promise<string | undefined>;
  activate(target: string): Promise<Result<void, ActivateFailure>>;
}
export interface Updater {
  state(): UpdateState;
  subscribe(cb: () => void): Cancel;
  trigger(t: UpdateTrigger): Promise<void>;
  accept(): Promise<void>;
  dismiss(): void;
  onChunkError(): void;
}
export const INSTALL_STATES = [
  "installed",
  "available",
  "ios-guide",
  "unsupported",
  "dismissed",
] as const;
export const PUSH_STATES = [
  "unsupported",
  "needs-install",
  "unconfigured",
  "default",
  "denied",
  "subscribed",
  "failed",
] as const;
export const PushApiFailures: Failures<{ offline: {}; refused: { status: number } }> =
  defineFailures({ offline: z.object({}), refused: z.object({ status: z.number() }) });
export type PushApiFailure = FailureOf<typeof PushApiFailures>;
export interface PushApi {
  vapidKey(): Promise<string | undefined>;
  register(sub: PushSubscriptionJSON, deviceId: string): Promise<Result<void, PushApiFailure>>;
  unregister(endpoint: string): Promise<void>;
}
export interface WebManifestInput {
  name: string;
  shortName: string;
  startUrl: string;
  themeColor: string;
  backgroundColor: string;
  icons: readonly WebIcon[];
}
export const BadgeFailures: Failures<{ unsupported: {} }> = defineFailures({
  unsupported: z.object({}),
});
export type BadgeFailure = FailureOf<typeof BadgeFailures>;

import { type CopyNamespace, defineCopy } from "@keel-kit/copy";
import type { Logger } from "@keel-kit/log";
import { defineFailures, type FailureOf, type Failures } from "@keel-kit/result";
import { z } from "zod";

const messages = {
  install: "Install app",
  guide: "Open Share, then choose Add to Home Screen.",
  update: "An update is ready",
  reload: "Reload",
  later: "Later",
  notifications: "Enable notifications",
  failed: "Try again",
  blocked: "Finish editing to reload",
} as const;
export const installableCopy: CopyNamespace<"installable", typeof messages> = defineCopy({
  id: "installable",
  baseLocale: "en",
  messages,
  translations: {
    de: {
      install: "App installieren",
      guide: "Öffne Teilen und wähle Zum Home-Bildschirm.",
      update: "Ein Update ist verfügbar",
      reload: "Neu laden",
      later: "Später",
      notifications: "Mitteilungen aktivieren",
      failed: "Erneut versuchen",
      blocked: "Zum Neuladen Bearbeitung beenden",
    },
  },
});
export type InstallState = (typeof INSTALL_STATES)[number];
export type PushState = (typeof PUSH_STATES)[number];
export type UpdatePolicy = (typeof UPDATE_POLICIES)[number];
export type UpdateTrigger = (typeof UPDATE_TRIGGERS)[number];
export interface UpdateFacts {
  policy: UpdatePolicy;
  current: string;
  available?: string;
  marker?: string | null;
  held: boolean;
  safe: boolean;
  accepted?: boolean;
}
export type UpdateDecision = "skip" | "wait" | "prompt" | "reload";
export interface UpdateState {
  decision: UpdateDecision;
  available?: string;
  failure?: ActivateFailure;
}
export interface WebIcon {
  src: string;
  sizes: string;
  type: string;
  purpose?: string;
}
export interface CachePlan {
  build: string;
  precache?: readonly string[];
  assets?: readonly string[];
  networkFirst?: readonly string[];
  fallback?: string;
  navigation?: boolean;
}
export interface Observable<T> {
  state(): T;
  subscribe(cb: () => void): Cancel;
}
export interface InstallPromptHandle extends Observable<InstallState> {
  prompt(): Promise<void>;
  dismiss(): void;
  dispose(): void;
}
export interface PushController extends Observable<PushState> {
  enable(): Promise<void>;
  disable(): Promise<void>;
  refresh(): Promise<void>;
}

export function installState(
  f: DisplayMode & { deferredPrompt: boolean; dismissed: boolean },
): InstallState {
  return f.standalone
    ? "installed"
    : f.dismissed
      ? "dismissed"
      : f.deferredPrompt
        ? "available"
        : f.ios
          ? "ios-guide"
          : "unsupported";
}
export function decideUpdate(f: UpdateFacts): UpdateDecision {
  if (!f.available || f.available === f.current || f.marker === f.available) return "skip";
  if (f.held) return "wait";
  if (f.accepted) return "reload";
  return f.policy === "prompt" ? "prompt" : f.safe ? "reload" : "wait";
}
export function createReloadHolds(editing: () => boolean = () => false): ReloadHolds {
  const holds = new Map<symbol, string>(),
    subs = new Set<() => void>();
  function notify() {
    for (const cb of subs) cb();
  }
  return {
    hold(reason) {
      const id = Symbol();
      holds.set(id, reason);
      notify();
      return () => {
        if (holds.delete(id)) notify();
      };
    },
    reasons: () => [...holds.values(), ...(editing() ? ["editing"] : [])],
    subscribe(cb) {
      subs.add(cb);
      return () => subs.delete(cb);
    },
  };
}
export interface UpdaterOptions {
  source: UpdateSource;
  policy: UpdatePolicy;
  holds: ReloadHolds;
  clock: Clock;
  storage: KeyValueStorage | null;
  minGapMs?: number;
  reload(): void;
  logger?: Logger;
}
export function createUpdater(o: UpdaterOptions): Updater & { dispose(): void } {
  const { source, storage, holds } = o,
    subs = new Set<() => void>();
  let state: UpdateState = { decision: "skip" },
    last = -Infinity,
    checking = false,
    activating = false,
    disposed = false,
    safe = false;
  let marker = storage?.get("reload"),
    chunk = storage?.get("chunk"),
    dismissed: string | undefined,
    accepted: string | undefined;
  function publish(s: UpdateState) {
    state = s;
    for (const cb of subs) cb();
  }
  async function evaluate(target = state.available) {
    if (disposed || activating || !target) return;
    const decision = decideUpdate({
      current: source.current,
      marker: marker ?? null,
      available: target,
      held: holds.reasons().length > 0,
      safe,
      accepted: accepted === target,
      policy: o.policy,
    });
    if (decision === "skip" || dismissed === target) {
      publish({ decision: "skip" });
      return;
    }
    if (decision !== "reload") {
      publish({ decision, available: target });
      return;
    }
    activating = true;
    publish({ decision, available: target });
    try {
      const r = await source.activate(target);
      if (disposed) return;
      if (!r.ok) {
        accepted = undefined;
        publish({ decision: "prompt", available: target, failure: r.error });
        return;
      }
      if (holds.reasons().length || (!safe && accepted !== target)) {
        publish({ decision: "wait", available: target });
        return;
      }
      marker = target;
      storage?.set("reload", target);
      publish({ decision: "skip" });
      o.reload();
    } finally {
      activating = false;
    }
  }
  const stop = holds.subscribe(() => {
    void evaluate();
  });
  return {
    state: () => state,
    subscribe(cb) {
      subs.add(cb);
      return () => subs.delete(cb);
    },
    dispose() {
      disposed = true;
      stop();
      subs.clear();
    },
    async trigger(t) {
      if (disposed) return;
      safe = t === "hidden" || t === "startup" || t === "navigation";
      if (checking || activating) return;
      const now = o.clock.now();
      if (now - last < (o.minGapMs ?? 30000)) {
        await evaluate();
        return;
      }
      last = now;
      checking = true;
      try {
        const target = await source.check();
        if (disposed) return;
        if (target) await evaluate(target);
        else await evaluate();
      } catch {
        o.logger?.warn("update.check");
      } finally {
        checking = false;
      }
    },
    async accept() {
      accepted = state.available;
      await evaluate();
    },
    dismiss() {
      if (!activating) {
        dismissed = state.available;
        accepted = undefined;
        publish({ decision: "skip" });
      }
    },
    onChunkError() {
      if (disposed || activating || chunk === source.current || holds.reasons().length) return;
      chunk = source.current;
      storage?.set("chunk", chunk);
      o.reload();
    },
  };
}
export function strategyFor(
  req: { url: URL; method: string; mode: string },
  origin: string,
  plan: CachePlan,
): "bypass" | "navigate" | "cache-first" | "network-first" {
  const { url, method, mode } = req;
  if (
    method !== "GET" ||
    url.origin !== origin ||
    url.pathname === "/api" ||
    url.pathname.startsWith("/api/")
  )
    return "bypass";
  if (mode === "navigate") return plan.navigation === false ? "bypass" : "navigate";
  if (
    plan.precache?.includes(url.pathname) ||
    plan.assets?.some((path) => url.pathname.startsWith(path))
  )
    return "cache-first";
  return plan.networkFirst?.some((path) => url.pathname.startsWith(path))
    ? "network-first"
    : "bypass";
}
export function cachesToDelete(
  existing: readonly string[],
  build: string,
  prefix: string,
): string[] {
  return existing.filter((k) => prefix.length > 0 && k.startsWith(prefix) && k !== prefix + build);
}
export interface WorkerPlan {
  cachePrefix: string;
  plan: CachePlan;
  fallback: PushPayload;
  actionIds: readonly string[];
}

import type { PushPayload } from "@keel-kit/push";
