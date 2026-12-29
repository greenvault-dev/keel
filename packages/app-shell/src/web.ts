import type { Cancel, Clock } from "@keel-kit/base";
import { systemClock } from "@keel-kit/base";
import type { KeyValueStorage } from "@keel-kit/device";
import { createVelocityTracker, projectRest } from "@keel-kit/motion";
import type { LayerHost, ScrollMemory } from "@keel-kit/ui-contracts";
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
    history: Pick<History, "state" | "pushState" | "replaceState" | "back" | "go">;
  };
  standalone?: boolean;
  onExitGuard?(): void;
}
export interface HistoryNavigator extends Navigator {
  dispose(): void;
  ready: Promise<void>;
  pop(): void;
}
/** The number of the entry below the app's first page. */
const FLOOR = -1;
function page(id: string): Route {
  return { page: id, params: {}, search: {} };
}
export function createHistoryNavigator(o: HistoryOptions): HistoryNavigator {
  const { codec, mode, boot } = o,
    win = o.win ?? window,
    h = win.history,
    subs = new Set<() => void>(),
    host = createLayerHost(mode);
  const entry = (): number | undefined =>
    typeof h.state?.keel === "number" ? h.state.keel : undefined;
  // Kept in the entry itself, because a reload forgets it.
  const hasFloor = () => h.state?.floored === true;
  const mark = () => (depth === 0 && floored ? { keel: 0, floored } : { keel: depth });
  let route = page(o.home),
    // The number of the current entry. The app's first page is 0.
    depth = entry() ?? 0,
    // Whether the first page has an entry below it.
    floored = hasFloor(),
    returning: { to: number; writes: (() => void)[] } | undefined,
    revision = 0,
    closed = false;
  const path = () => codec.parse(new URL(win.location.href));
  function notify() {
    for (const cb of subs) cb();
  }
  /** The browser moves later than asked. A write in between would land on the wrong entry. */
  function record(change: () => void) {
    if (returning) returning.writes.push(change);
    else change();
  }
  /** Nothing lay behind the app, so its lowest entry is a page again. */
  function land() {
    if (depth >= 0) return;
    depth = 0;
    floored = false;
    record(() => h.replaceState({ keel: 0 }, ""));
  }
  /**
   * Back can only close a layer when it has an entry of this app to move to. The first page has none, so it gets
   * one below it, which Back passes when no layer is open. That happens before a second page follows, or with the
   * first layer: once there is a page to go forward to, a new entry would delete it.
   */
  function layFloor() {
    if (depth !== 0 || floored) return;
    floored = true;
    const state = mark();
    record(() => {
      h.replaceState({ keel: FLOOR }, "");
      h.pushState(state, "");
    });
  }
  const layers: LayerHost = {
    register(layer) {
      land();
      layFloor();
      return host.register(layer);
    },
    dismiss: () => host.dismiss(),
  };
  function write(r: Route, replace: boolean) {
    const url = codec.format(r),
      push = !replace && mode !== "dismiss-only";
    revision++;
    land();
    if (push) {
      layFloor();
      depth++;
    }
    const state = mark();
    record(() => (push ? h.pushState(state, "", url) : h.replaceState(state, "", url)));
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
    const from = entry();
    if (returning) {
      if (from !== undefined && from !== returning.to) {
        h.go(returning.to - from);
        return;
      }
      const { writes } = returning;
      returning = undefined;
      for (const change of writes) change();
      return;
    }
    if (from !== undefined && from !== depth) {
      // The browser has already left the entry the layer lies on. Overwriting this one would lose its page.
      const to = depth;
      returning = { to, writes: [] };
      if (host.dismiss()) {
        h.go(to - from);
        return;
      }
      returning = undefined;
    }
    if (from !== undefined && from < 0) {
      depth = from;
      h.back();
      return;
    }
    if (host.dismiss() || mode === "dismiss-only") {
      if (mode === "dismiss-only" && o.standalone && route.page === o.home && !path())
        o.onExitGuard?.();
      h.replaceState(mark(), "", codec.format(route));
      return;
    }
    // A link within the page adds an entry without a number.
    depth = from ?? depth + 1;
    floored = hasFloor();
    void resolve();
  }
  const cancel = installHistorySync({ pop }, win);
  return {
    layers,
    current: () => route,
    go: (r, options) => write(r, options?.replace === true),
    back(fallback) {
      if (host.dismiss()) return;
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
