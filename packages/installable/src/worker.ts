/// <reference lib="webworker" />
import { type PushPayload, pushPayloadSchema } from "@keel-kit/push";
import { type CachePlan, cachesToDelete, strategyFor } from "./index.ts";
import { ACTIVATE, IDENTITY, NAVIGATE } from "./protocol.ts";
export interface WorkerPlan {
  cachePrefix: string;
  plan: CachePlan;
  fallback: PushPayload;
  actionIds: readonly string[];
}
export function installWorker(
  o: WorkerPlan,
  scope: ServiceWorkerGlobalScope = globalThis as unknown as ServiceWorkerGlobalScope,
): void {
  const { plan, cachePrefix } = o,
    cacheName = cachePrefix + plan.build,
    origin = scope.location.origin;
  const schema = pushPayloadSchema(o.actionIds),
    fallback = schema.parse(o.fallback);
  scope.addEventListener("install", (event) =>
    event.waitUntil(
      (async () => {
        const entries = (plan.precache ?? []).filter(
          (path) =>
            strategyFor(
              { url: new URL(path, origin), method: "GET", mode: "same-origin" },
              origin,
              plan,
            ) !== "bypass",
        );
        await (await scope.caches.open(cacheName)).addAll(entries);
      })(),
    ),
  );
  scope.addEventListener("activate", (event) =>
    event.waitUntil(
      (async () => {
        const old = cachesToDelete(await scope.caches.keys(), plan.build, cachePrefix);
        await Promise.all(old.map((name) => scope.caches.delete(name)));
        await scope.clients.claim();
      })(),
    ),
  );
  scope.addEventListener("message", (e) => {
    if (e.data?.type === IDENTITY) e.ports[0]?.postMessage(plan.build);
    if (e.data?.type === ACTIVATE && e.data.target === plan.build) e.waitUntil(scope.skipWaiting());
  });
  scope.addEventListener("fetch", (e) => {
    const req = e.request;
    const strategy = strategyFor(
      { url: new URL(req.url), method: req.method, mode: req.mode },
      origin,
      plan,
    );
    if (strategy === "bypass") return;
    e.respondWith(
      (async () => {
        const cache = await scope.caches.open(cacheName).catch(() => undefined);
        if (strategy === "cache-first") {
          const hit = await cache?.match(req);
          if (hit) return hit;
        }
        try {
          const r = await scope.fetch(req);
          if (
            strategy !== "navigate" &&
            r.ok &&
            !r.redirected &&
            r.status !== 206 &&
            !/no-store|private/i.test(r.headers.get("cache-control") ?? "")
          )
            await cache?.put(req, r.clone()).catch(() => undefined);
          return r;
        } catch {
          const fallbackKey = strategy === "navigate" ? plan.fallback : req;
          return (fallbackKey && (await cache?.match(fallbackKey))) || Response.error();
        }
      })(),
    );
  });
  scope.addEventListener("push", (e) => {
    let payload = fallback;
    try {
      payload = schema.safeParse(e.data?.json()).data ?? fallback;
    } catch {
      /* Unreadable payload uses the application fallback. */
    }
    const { body, actions, tag, renotify, title } = payload;
    const options = {
      body,
      data: payload,
      ...(actions ? { actions } : {}),
      ...(tag ? { tag, renotify: renotify ?? false } : {}),
    };
    e.waitUntil(scope.registration.showNotification(title, options));
  });
  scope.addEventListener("notificationclick", (e) => {
    e.notification.close();
    const payload = schema.safeParse(e.notification.data).data ?? fallback;
    const action = payload.actions?.find((a) => a.action === e.action)?.action;
    e.waitUntil(
      (async () => {
        const clients = await scope.clients.matchAll({ type: "window", includeUncontrolled: true });
        const client = clients.find((c) => c.visibilityState === "visible") ?? clients[0];
        if (!client) {
          await scope.clients.openWindow(payload.url);
          return;
        }
        client.postMessage({ type: NAVIGATE, path: payload.url, action, data: payload.data }, []);
        await client.focus();
      })(),
    );
  });
}
