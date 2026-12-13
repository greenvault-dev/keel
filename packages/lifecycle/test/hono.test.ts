import { fakeClock } from "@keel-kit/base/testing/clock";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { healthRoutes } from "../src/hono.ts";
import { createLifecycle } from "../src/index.ts";

function setup(paths?: Parameters<typeof healthRoutes>[1]) {
  const l = createLifecycle({ build: { version: "1", commit: "c" }, clock: fakeClock() });
  const app = new Hono().route("/", healthRoutes(l, paths));
  return { l, app };
}

describe("healthRoutes", () => {
  it.each([
    ["/healthz", 200],
    ["/readyz", 200],
    ["/health", 200],
  ])("GET %s answers %i while ready", async (path, status) => {
    const { app } = setup();
    expect((await app.request(path)).status).toBe(status);
  });

  it("turns readiness and health to 503 while a gating component has failed, liveness stays 200", async () => {
    const { l, app } = setup();
    l.register({ name: "db", gatesReadiness: true, status: () => "failed" });
    expect((await app.request("/healthz")).status).toBe(200);
    expect((await app.request("/readyz")).status).toBe(503);
    const health = await app.request("/health");
    expect(health.status).toBe(503);
    expect(await health.json()).toMatchObject({ status: "degraded", commit: "c", version: "1" });
  });

  it("answers /health with the report when a component's detail cannot be written as JSON", async () => {
    const { l, app } = setup();
    l.register({
      name: "rows",
      gatesReadiness: false,
      status: () => "ok",
      detail: () => ({ n: 1n }),
    });
    const health = await app.request("/health");
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({
      components: { rows: { status: "ok", gatesReadiness: false } },
    });
  });

  it("serves the paths the app chooses", async () => {
    const { app } = setup({ liveness: "/live", readiness: "/ready", health: "/status" });
    expect((await app.request("/live")).status).toBe(200);
    expect((await app.request("/ready")).status).toBe(200);
    expect((await app.request("/status")).status).toBe(200);
    expect((await app.request("/healthz")).status).toBe(404);
  });
});
