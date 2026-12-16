import { type Cancel, type Clock, every, type FetchLike, systemIds } from "@keel-kit/base";
import { type KeyValueStorage, prefixed } from "@keel-kit/device";
import { displayMode } from "@keel-kit/device/web";
import { BUILD_META_NAME } from "@keel-kit/lifecycle/build";
import type { Form } from "@keel-kit/ui-contracts";
import type { ClientHealth, HealthEnv } from "./index.ts";

export function browserEnv(o: {
  storage: KeyValueStorage | null;
  endpoint: string;
  fetch: FetchLike;
  clock: Clock;
  form(): Form;
  win?: Window;
}): HealthEnv {
  const w = o.win ?? window;
  const { fetch } = o;
  return {
    storage: o.storage,
    clock: o.clock,
    backoff: { baseMs: 30000, maxMs: 1800000, jitter: "none" },
    build: () =>
      w.document.querySelector('meta[name="' + BUILD_META_NAME + '"]')?.getAttribute("content") ??
      null,
    device: () => ({
      ua: w.navigator.userAgent.slice(0, 512),
      viewportW: w.innerWidth,
      viewportH: w.innerHeight,
      dpr: w.devicePixelRatio,
      standalone: displayMode(w).standalone,
      form: o.form(),
      reducedMotion: w.matchMedia("(prefers-reduced-motion: reduce)").matches,
    }),
    async send(report) {
      return (
        await fetch(o.endpoint, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(report),
        })
      ).status;
    },
  };
}
export function installHealth<B extends string>(
  h: ClientHealth<B>,
  o: { win?: Window; beatMs?: number; stallMs?: number; staleRunMs?: number } = {},
): Cancel {
  const w = o.win ?? window,
    d = w.document,
    clock = h.clock,
    beat = o.beatMs ?? 1000,
    stall = o.stallMs ?? 3000,
    stale = o.staleRunMs ?? 60000;
  const runs = h.storage && prefixed(h.storage, "runs"),
    run = systemIds.next();
  const ac = new AbortController(),
    options = { signal: ac.signal };
  let last = clock.now(),
    probe: number | undefined,
    started = last,
    reported = false,
    hidden = d.hidden;
  for (const key of runs?.keys() ?? []) {
    const t = Number(runs?.get(key));
    if (last - t > stale) {
      runs?.remove(key);
      h.liveness("unclean_exit", "stale");
    }
  }
  function stopProbe() {
    if (probe !== undefined) w.cancelAnimationFrame(probe);
    probe = undefined;
    reported = false;
  }
  function visible(show: boolean) {
    hidden = !show;
    last = clock.now();
    stopProbe();
    if (hidden) runs?.remove(run);
    else runs?.set(run, String(last));
  }
  function checkFrame() {
    if (!reported && clock.now() - started >= stall) {
      reported = true;
      h.liveness("stall", "render");
    }
  }
  visible(!d.hidden);
  h.breadcrumb("boot");
  w.addEventListener("error", (e) => h.captureError("window-error", e.error), options);
  w.addEventListener(
    "unhandledrejection",
    (e) => h.captureError("unhandled-rejection", e.reason),
    options,
  );
  for (const event of ["popstate", "hashchange"])
    w.addEventListener(event, () => h.breadcrumb("route"), options);
  w.addEventListener(
    "online",
    () => {
      h.breadcrumb("online");
      void h.flush({ force: true });
    },
    options,
  );
  w.addEventListener(
    "pageshow",
    () => {
      visible(!d.hidden);
      h.breadcrumb("pageshow");
    },
    options,
  );
  w.addEventListener("pagehide", () => visible(false), options);
  d.addEventListener(
    "visibilitychange",
    () => {
      visible(!d.hidden);
      h.breadcrumb("visibility", { hidden });
    },
    options,
  );
  const cancel = every(clock, beat, () => {
    if (hidden || d.hidden) return;
    const now = clock.now(),
      gap = now - last;
    last = now;
    runs?.set(run, String(now));
    if (gap >= stall) {
      stopProbe();
      if (gap < stale) h.liveness("stall", "beat");
    }
    if (probe !== undefined) {
      checkFrame();
      return;
    }
    started = now;
    probe = w.requestAnimationFrame(() => {
      if (!hidden && !d.hidden && clock.now() - last < stall) checkFrame();
      probe = undefined;
      reported = false;
    });
  });
  return () => {
    ac.abort();
    cancel();
    visible(false);
  };
}
