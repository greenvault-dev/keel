// The health vocabulary: component statuses, the report, and how a report becomes an HTTP answer.

import { z } from "zod";

export const COMPONENT_STATUSES = ["not_configured", "ok", "failed"] as const;
export type ComponentStatus = (typeof COMPONENT_STATUSES)[number];
export const ComponentStatusSchema: z.ZodType<ComponentStatus> = z.enum(COMPONENT_STATUSES);

/**
 * One part of the server that reports its health. A gating component's failure takes the server out of
 * readiness; a non-gating one is reported only. not_configured is healthy: a feature the deployment
 * leaves off is not a fault. A status() that throws, hangs past the status timeout or answers anything
 * outside COMPONENT_STATUSES counts as failed.
 */
export interface Component {
  name: string;
  gatesReadiness: boolean;
  status(): ComponentStatus | Promise<ComponentStatus>;
  detail?(): Record<string, unknown>;
}

/**
 * ok: every component is ok or not_configured. degraded: some component failed (whether it gates
 * readiness is in its entry). draining: shutdown has begun.
 */
export const HEALTH_STATUSES = ["ok", "degraded", "draining"] as const;
export type HealthStatus = (typeof HEALTH_STATUSES)[number];
export const HealthStatusSchema: z.ZodType<HealthStatus> = z.enum(HEALTH_STATUSES);

export interface ComponentReport {
  status: ComponentStatus;
  gatesReadiness: boolean;
  detail?: Record<string, unknown>;
}

export interface HealthReport {
  status: HealthStatus;
  version: string;
  commit: string;
  startedAt: string;
  components: Record<string, ComponentReport>;
}

/**
 * The wire shape of /health, for clients that read it. Fields it does not know are dropped, not refused, so
 * a client keeps reading the reports of a newer server: a field is added without breaking older readers.
 */
export const healthReportSchema: z.ZodType<HealthReport> = z.object({
  status: HealthStatusSchema,
  version: z.string(),
  commit: z.string(),
  startedAt: z.string(),
  components: z.record(
    z.string(),
    z.object({
      status: ComponentStatusSchema,
      gatesReadiness: z.boolean(),
      detail: z.record(z.string(), z.unknown()).exactOptional(),
    }),
  ),
});

/** Ready: not draining, and no component that gates readiness has failed. */
export function isReady(report: HealthReport): boolean {
  if (report.status === "draining") return false;
  return Object.values(report.components).every((c) => !c.gatesReadiness || c.status !== "failed");
}

const NO_STORE = { "content-type": "application/json", "cache-control": "no-store" } as const;

/** A JSON answer that no cache keeps. */
export function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), { status, headers: NO_STORE });
}

/** The /health answer: the whole report, 200 while ready and 503 otherwise. */
export function healthResponse(report: HealthReport): Response {
  return jsonResponse(report, isReady(report) ? 200 : 503);
}
