import { systemClock } from "@keel-kit/base";
import { fakeClock } from "@keel-kit/base/testing/clock";
import { memoryLogger } from "@keel-kit/log/testing/logger";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { healthRoutes } from "../src/hono.ts";
import { createLifecycle } from "../src/index.ts";
import { DEFAULT_CLOSE_GRACE_MS, serve } from "../src/node.ts";

const HOST = "127.0.0.1";

function setup() {
  const logger = memoryLogger();
  const lifecycle = createLifecycle({
    build: { version: "1", commit: "c" },
    clock: systemClock({ unref: true }),
    logger,
    drainDelayMs: 0,
    deadlineMs: 3_000,
  });
  return { lifecycle, logger };
}

const refused = async (url: string): Promise<boolean> => {
  try {
    await fetch(url);
    return false;
  } catch {
    return true;
  }
};

describe("serve", () => {
  it("serves on a free port and closes in shutdown", async () => {
    const { lifecycle } = setup();
    const app = new Hono().route("/", healthRoutes(lifecycle));
    const { port } = await serve({ fetch: app.fetch, port: 0, host: HOST, lifecycle });
    const url = `http://${HOST}:${port}/healthz`;
    expect((await fetch(url)).status).toBe(200);
    expect((await lifecycle.shutdown("test")).ok).toBe(true);
    expect(await refused(url)).toBe(true);
  });

  it("lets a request in flight finish", async () => {
    const { lifecycle, logger } = setup();
    const gate = Promise.withResolvers<void>();
    const release = gate.resolve;
    const arrival = Promise.withResolvers<void>();
    const started = arrival.resolve;
    const arrived = arrival.promise;
    const { port } = await serve({
      fetch: async () => {
        started();
        await gate.promise;
        return new Response("done");
      },
      port: 0,
      host: HOST,
      lifecycle,
      logger,
    });
    const pending = fetch(`http://${HOST}:${port}/`);
    await arrived;
    lifecycle.onShutdown("close-connections", "release", () => release());
    const outcome = lifecycle.shutdown("test");
    const res = await pending;
    expect(await res.text()).toBe("done");
    expect((await outcome).ok).toBe(true);
    expect(logger.lines.some((l) => l.event === "lifecycle.server_connections_forced")).toBe(false);
  });

  it("closes a stream that outlives the grace", async () => {
    const { lifecycle, logger } = setup();
    const grace = fakeClock();
    const closeGraceMs = 1_000;
    const { port } = await serve({
      fetch: () =>
        new Response(new ReadableStream({ start: (c) => c.enqueue(new Uint8Array([1])) })),
      port: 0,
      host: HOST,
      lifecycle,
      logger,
      closeGraceMs,
      clock: grace,
    });
    const res = await fetch(`http://${HOST}:${port}/`);
    expect(res.status).toBe(200);
    const body = res.text().then(
      () => "ended",
      () => "cut",
    );
    const outcome = lifecycle.shutdown("test");
    // The grace starts in close-connections; until then nothing waits on its clock.
    while (grace.pending() === 0) await new Promise((r) => setImmediate(r));
    const forced = (): boolean =>
      logger.lines.some((l) => l.event === "lifecycle.server_connections_forced");
    expect(forced()).toBe(false);
    await grace.advance(closeGraceMs);
    expect((await outcome).ok).toBe(true);
    expect(forced()).toBe(true);
    expect(await body).toBe("cut");
  });

  it("keeps the default grace within a short deadline", async () => {
    const { lifecycle, logger } = setup();
    const grace = fakeClock();
    const { port } = await serve({
      fetch: () =>
        new Response(new ReadableStream({ start: (c) => c.enqueue(new Uint8Array([1])) })),
      port: 0,
      host: HOST,
      lifecycle,
      logger,
      clock: grace,
    });
    const res = await fetch(`http://${HOST}:${port}/`);
    void res.text().catch(() => {});
    const outcome = lifecycle.shutdown("test");
    while (grace.pending() === 0) await new Promise((r) => setImmediate(r));
    // setup's deadline is 3 s: the default grace is half of it, not DEFAULT_CLOSE_GRACE_MS.
    await grace.advance(lifecycle.deadlineMs / 2);
    expect((await outcome).ok).toBe(true);
    expect(logger.lines.some((l) => l.event === "lifecycle.close_grace_exceeds_deadline")).toBe(
      false,
    );
  });

  it("warns when the grace it is given cannot finish within the deadline", async () => {
    const { lifecycle, logger } = setup();
    await serve({
      fetch: () => new Response("ok"),
      port: 0,
      host: HOST,
      lifecycle,
      logger,
      closeGraceMs: DEFAULT_CLOSE_GRACE_MS,
    });
    expect(
      logger.lines.find((l) => l.event === "lifecycle.close_grace_exceeds_deadline"),
    ).toMatchObject({
      level: "warn",
      closeGraceMs: DEFAULT_CLOSE_GRACE_MS,
      deadlineMs: 3_000,
    });
    expect((await lifecycle.shutdown("test")).ok).toBe(true);
  });

  it("closes at once and rejects when the lifecycle is already past its hooks", async () => {
    const first = setup();
    const { port } = await serve({
      fetch: () => new Response("x"),
      port: 0,
      host: HOST,
      lifecycle: first.lifecycle,
    });
    expect((await first.lifecycle.shutdown("test")).ok).toBe(true);
    const late = setup();
    expect((await late.lifecycle.shutdown("test")).ok).toBe(true);
    await expect(
      serve({
        fetch: () => new Response("y"),
        port,
        host: HOST,
        lifecycle: late.lifecycle,
        logger: late.logger,
      }),
    ).rejects.toThrow(/past close-connections/);
    expect(late.logger.lines.some((l) => l.event === "lifecycle.server_too_late")).toBe(true);
    expect(await refused(`http://${HOST}:${port}/`)).toBe(true);
    // The port is free again: the late listener was closed, not left behind.
    const again = setup();
    const reused = await serve({
      fetch: () => new Response("z"),
      port,
      host: HOST,
      lifecycle: again.lifecycle,
    });
    expect(reused.port).toBe(port);
    expect((await again.lifecycle.shutdown("test")).ok).toBe(true);
  });

  it("rejects when the port is taken and registers nothing", async () => {
    const first = setup();
    const { port } = await serve({
      fetch: () => new Response("x"),
      port: 0,
      host: HOST,
      lifecycle: first.lifecycle,
      logger: first.logger,
    });
    const second = setup();
    await expect(
      serve({
        fetch: () => new Response("y"),
        port,
        host: HOST,
        lifecycle: second.lifecycle,
        logger: second.logger,
      }),
    ).rejects.toMatchObject({ code: "EADDRINUSE" });
    expect((await second.lifecycle.shutdown("test")).ok).toBe(true);
    expect(second.logger.lines.some((l) => l.event === "lifecycle.server_closing")).toBe(false);
    expect(second.logger.lines.some((l) => l.event === "lifecycle.server_listening")).toBe(false);
    expect((await first.lifecycle.shutdown("test")).ok).toBe(true);
    expect(first.logger.lines.some((l) => l.event === "lifecycle.server_closing")).toBe(true);
  });
});
