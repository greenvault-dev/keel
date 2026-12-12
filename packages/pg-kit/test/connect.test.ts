import { createServer, type Server, type Socket } from "node:net";
import { fakeClock } from "@keel-kit/base/testing/clock";
import { seededRandom } from "@keel-kit/base/testing/random";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { connectWithRetry } from "../src/index.ts";

// A server that accepts and never answers: each connect hangs until timeoutMs on the fake clock.
describe("connectWithRetry", () => {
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

  it("bounds each connect by timeoutMs and counts every attempt", async () => {
    const clock = fakeClock();
    const pending = connectWithRetry(`postgres://u:p@127.0.0.1:${port}/db`, {
      timeoutMs: 60_000,
      clock,
      random: seededRandom(1),
      backoff: { baseMs: 100, maxMs: 100, jitter: "none", maxAttempts: 3 },
    });
    const state = { done: false };
    void pending.then(() => {
      state.done = true;
    });
    // 3 connects of exactly 60 s and 2 waits of 100 ms, all on the fake clock: one millisecond
    // short of that the call is still waiting, and at that instant it has given up.
    const total = 3 * 60_000 + 2 * 100;
    await clock.advance(total - 1);
    expect(state.done).toBe(false);
    await clock.advance(1);
    expect(state.done).toBe(true);
    const result = await pending;
    expect(result.ok ? undefined : result.error).toMatchObject({ kind: "timeout", attempts: 3 });
  });
});
