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

/** A Postgres ErrorResponse with the given SQLSTATE, as the server sends it before closing. */
function errorResponse(code: string, message: string): Buffer {
  const fields = Buffer.from(`SFATAL\0C${code}\0M${message}\0\0`, "utf8");
  const head = Buffer.alloc(5);
  head.write("E", 0, "latin1");
  head.writeInt32BE(fields.length + 4, 1);
  return Buffer.concat([head, fields]);
}

// Under password authentication a role that does not exist yet answers 28P01 exactly as a wrong password
// does, so an authentication failure is retried like any other and still ends as `timeout`.
describe("connectWithRetry on an authentication failure", () => {
  let server: Server;
  let port = 0;
  let connects = 0;
  beforeEach(async () => {
    connects = 0;
    server = createServer((s) => {
      connects += 1;
      s.once("data", () => {
        s.end(errorResponse("28P01", 'password authentication failed for user "u"'));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    port = typeof address === "object" && address !== null ? address.port : 0;
  });
  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("retries 28P01 until the attempts are spent and names it as the cause", async () => {
    const clock = fakeClock();
    const pending = connectWithRetry(`postgres://u:p@127.0.0.1:${port}/db`, {
      timeoutMs: 60_000,
      clock,
      random: seededRandom(1),
      backoff: { baseMs: 0, maxMs: 0, jitter: "none", maxAttempts: 2 },
    });
    const state = { done: false };
    void pending.then(() => {
      state.done = true;
    });
    // Refusals arrive over real sockets. The fake clock never moves, so the 60 s connect timeout cannot
    // fire: advance(0) only runs the zero backoff wait, and only the server's answers end the attempts.
    while (!state.done) {
      await new Promise((resolve) => setImmediate(resolve));
      await clock.advance(0);
    }
    const result = await pending;
    const failure = result.ok ? undefined : result.error;
    expect(failure).toMatchObject({ kind: "timeout", attempts: 2 });
    expect(failure?.message).toMatch(/28P01: password authentication failed for user "u"$/);
    expect(connects).toBe(2);
  });
});
