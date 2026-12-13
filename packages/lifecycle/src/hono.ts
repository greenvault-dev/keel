// lifecycle/hono (neutral): the health routes as a Hono app to mount. hono is an optional peer.

import { Hono } from "hono";
import { healthResponse } from "./health.ts";
import type { Lifecycle } from "./lifecycle.ts";

export interface HealthPaths {
  /** Liveness: always 200 while the process runs. Default /healthz. */
  readonly liveness?: string;
  /** Readiness: 503 while draining or while a gating component has failed. Default /readyz. */
  readonly readiness?: string;
  /** The full HealthReport, with the readiness status code. Default /health. */
  readonly health?: string;
}

export const DEFAULT_HEALTH_PATHS: Readonly<Required<HealthPaths>> = Object.freeze({
  liveness: "/healthz",
  readiness: "/readyz",
  health: "/health",
});

/** GET routes for liveness, readiness and the health report; mount with `app.route("/", healthRoutes(l))`. */
export function healthRoutes(l: Lifecycle, paths?: HealthPaths): Hono {
  const p = { ...DEFAULT_HEALTH_PATHS, ...paths };
  const app = new Hono();
  app.get(p.liveness, () => l.liveness());
  app.get(p.readiness, () => l.readiness());
  app.get(p.health, async () => healthResponse(await l.health()));
  return app;
}
