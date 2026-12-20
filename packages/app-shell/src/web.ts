import type { Cancel, Clock } from "@keel-kit/base";
import { systemClock } from "@keel-kit/base";
import type { KeyValueStorage } from "@keel-kit/device";
import { createVelocityTracker, projectRest } from "@keel-kit/motion";
import type { ScrollMemory } from "@keel-kit/ui-contracts";
import {
  createLayerHost,
  type HistoryMode,
  type Navigator,
  type Route,
  type RouteCodec,
} from "./index.ts";
export interface BootResolver {
  ready: Promise<unknown>;
  waitMs: number;
  clock?: Clock;
  resolve(route: Route): Promise<Route | "unknown" | "retry">;
  notice(reason: "unknown" | "retry", retry: () => void): void;
}
export interface HistoryOptions {
  codec: RouteCodec;
  mode: HistoryMode;
  home: string;
  boot?: BootResolver;
  win?: EventTarget & {
    location: Pick<Location, "href">;
    history: Pick<History, "state" | "pushState" | "replaceState" | "back">;
  };
  standalone?: boolean;
  onExitGuard?(): void;
}
export interface HistoryNavigator extends Navigator {
  dispose(): void;
  ready: Promise<void>;
  pop(): void;
}
function page(id: string): Route {
  return { page: id, params: {}, search: {} };
}
export function createHistoryNavigator(o: HistoryOptions): HistoryNavigator {
  const { codec, mode, boot } = o,
    win = o.win ?? window,
    h = win.history,
    subs = new Set<() => void>(),
    layers = createLayerHost(mode);
  let route = page(o.home),
    depth = 0,
    revision = 0,
    closed = false;
  const path = () => codec.parse(new URL(win.location.href));
  function notify() {
    for (const cb of subs) cb();
  }
  function write(r: Route, replace: boolean) {
    const url = codec.format(r);
    revision++;
    if (replace || mode === "dismiss-only") h.replaceState({ keel: depth }, "", url);
    else h.pushState({ keel: ++depth }, "", url);
    route = r;
    notify();
  }
  async function resolve() {
    const id = ++revision,
      requested = path();
    if (!boot) {
      write(requested ?? page(o.home), true);
      return;
    }
    const retry = () => {
      if (!closed && id === revision) void resolve();
    };
    const clock = boot.clock ?? systemClock;
    const timer = Promise.withResolvers<void>(),
      cancel = clock.setTimeout(() => timer.resolve(), boot.waitMs);
    let result: Route | "retry" | "unknown";
    try {
      await Promise.race([boot.ready, timer.promise]);
      if (id !== revision) return;
      result = requested ? await boot.resolve(requested) : "unknown";
    } catch {
      result = "retry";
    } finally {
      cancel();
    }
    if (id !== revision) return;
    if (result === "retry") {
      boot.notice("retry", retry);
      return;
    }
    if (result === "unknown") boot.notice("unknown", retry);
    write(result === "unknown" ? page(o.home) : result, true);
  }
  function pop() {
    if (layers.dismiss() || mode === "dismiss-only") {
      if (mode === "dismiss-only" && o.standalone && route.page === o.home && !path())
        o.onExitGuard?.();
      h.replaceState({ keel: depth }, "", codec.format(route));
      return;
    }
    depth = typeof h.state?.keel === "number" ? h.state.keel : 0;
    void resolve();
  }
  const cancel = installHistorySync({ pop }, win);
  return {
    layers,
    current: () => route,
    go: (r, options) => write(r, options?.replace === true),
    back(fallback) {
      if (layers.dismiss()) return;
      if (mode === "pages" && depth > 0) h.back();
      else if (route.page !== fallback) write(page(fallback), true);
      else if (o.standalone) o.onExitGuard?.();
    },
    subscribe(cb) {
      subs.add(cb);
      return () => subs.delete(cb);
    },
    ready: resolve(),
    pop,
    dispose() {
      closed = true;
      revision++;
      cancel();
      subs.clear();
    },
  };
}
export function installHistorySync(
  navigator: Pick<HistoryNavigator, "pop">,
  win: EventTarget = window,
): Cancel {
  function pop() {
    navigator.pop();
  }
  win.addEventListener("popstate", pop);
  return () => win.removeEventListener("popstate", pop);
}
export function sessionScrollMemory(storage: KeyValueStorage): ScrollMemory {
  return {
    get(key) {
      const raw = storage.get("scroll." + key);
      return raw !== null && Number.isFinite(Number(raw)) ? Number(raw) : undefined;
    },
    set(key, value) {
      storage.set("scroll." + key, String(value));
    },
  };
}
export async function bootApp(o: {
  beforeRender: readonly (() => unknown)[];
  render(): void;
  ready?: Promise<unknown>;
}): Promise<void> {
  for (const step of o.beforeRender) await step();
  await o.ready;
  o.render();
}
export function cancelUaEdgeGestures(
  o: { win?: Window; edgePx?: number; onSwipe?(edge: "left" | "right"): void } = {},
): Cancel {
  const win = o.win ?? window,
    tracker = createVelocityTracker();
  let start: Touch | undefined,
    edge: "left" | "right" = "left";
  function down(e: TouchEvent) {
    const t = e.touches[0],
      distance = o.edgePx ?? 20;
    start = undefined;
    if (!t || e.touches.length !== 1 || Math.min(t.clientX, win.innerWidth - t.clientX) > distance)
      return;
    start = t;
    edge = t.clientX <= distance ? "left" : "right";
    tracker.reset();
    tracker.add(t.clientX, t.clientY, e.timeStamp);
    if (e.cancelable) e.preventDefault();
  }
  function move(e: TouchEvent) {
    const t = e.touches[0];
    if (start && t) tracker.add(t.clientX, t.clientY, e.timeStamp);
  }
  function end(e: TouchEvent) {
    const t = e.changedTouches[0];
    if (start && t) {
      const dx = t.clientX - start.clientX,
        dy = t.clientY - start.clientY;
      if (
        Math.abs(dx) > Math.abs(dy) &&
        projectRest(dx, tracker.velocity(e.timeStamp).x) * (edge === "left" ? 1 : -1) >
          win.innerWidth / 4
      )
        o.onSwipe?.(edge);
    }
    start = undefined;
  }
  win.addEventListener("touchstart", down, { passive: false });
  win.addEventListener("touchmove", move);
  win.addEventListener("touchend", end);
  return () => {
    win.removeEventListener("touchstart", down);
    win.removeEventListener("touchmove", move);
    win.removeEventListener("touchend", end);
  };
}

/** Don't bring up a touch keyboard or move focus away from a newer input. */
export function canRestoreFocus(win: Window): boolean {
  const { activeElement, body } = win.document;
  return (
    !win.matchMedia("(pointer: coarse)").matches &&
    (activeElement === body || activeElement?.tagName === "BUTTON")
  );
}
