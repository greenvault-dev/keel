import { createServer, type Server, type Socket } from "node:net";
import { fakeClock } from "@keel-kit/base/testing/clock";
import { seededRandom } from "@keel-kit/base/testing/random";
import { memoryLogger } from "@keel-kit/log/testing/logger";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createListener } from "../src/listen.ts";

// A server that accepts and never answers: each listener connect fails at connectTimeoutMs on the fake clock.
describe("createListener during an outage", () => {
  let server: Server;
  const sockets: Socket[] = [];
  let port = 0;
  beforeEach(async () => {
    server = createServer((s) => {
      sockets.push(s);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    port = typeof address === "object" && address !== null ? address.port : 0;
  });
  afterEach(async () => {
    for (const s of sockets.splice(0)) s.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("warns on the 1st, 2nd, 4th, 8th and 16th failure and logs the rest at debug", async () => {
    const clock = fakeClock();
    const logger = memoryLogger();
    const listener = createListener({
      directUrl: `postgres://u:p@127.0.0.1:${port}/db`,
      applicationName: "outage-test",
      backoff: { baseMs: 500, maxMs: 500, jitter: "none" },
      clock,
      random: seededRandom(1),
      connectTimeoutMs: 1_000,
      logger,
    });
    void listener.start();
    // 20 connects of 1 000 ms, each followed by a 500 ms wait.
    await clock.advance(20 * 1_500);
    await listener.stop();
    const failed = logger.lines.filter((l) => l.event === "pg.listen.connect_failed");
    expect(failed.length).toBeGreaterThanOrEqual(20);
    const warned = failed.filter((l) => l.level === "warn").map((l) => l["failures"]);
    expect(warned).toEqual([1, 2, 4, 8, 16]);
    expect(failed.filter((l) => l.level === "debug").length).toBe(failed.length - 5);
  });
});
