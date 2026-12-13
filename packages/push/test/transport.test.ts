import { createServer, request as httpRequest, type Server } from "node:http";
import { fakeClock } from "@keel-kit/base/testing/clock";
import { memoryLogger } from "@keel-kit/log/testing/logger";
import { afterEach, describe, expect, it } from "vitest";
import { retryAfterMs } from "../src/send.ts";
import { type WebPushLib, webPushTransport } from "../src/server.ts";
import { fakePushTransport } from "../src/testing/push-transport.ts";
import { fakeWebPushLib } from "../src/testing/web-push-lib.ts";
import { examplePayload, exampleSubscription } from "../src/testing.ts";
import { classifyThrown, postForStatus } from "../src/web-push-transport.ts";
import { PRIVATE_KEY, PUBLIC_KEY, SUBJECT, vapid } from "./helpers.ts";

const settledYet = async (p: Promise<unknown>): Promise<boolean> => {
  const pending = Symbol("pending");
  return (await Promise.race([p, Promise.resolve(pending)])) !== pending;
};

describe("webPushTransport", () => {
  it("signs with the VAPID keys and passes the defaults", async () => {
    const lib = fakeWebPushLib();
    await webPushTransport(vapid(), { lib, clock: fakeClock() }).send(
      exampleSubscription(),
      examplePayload(),
    );
    const [sub, body, options] = lib.calls[0] ?? [];
    expect(sub).toEqual({
      endpoint: exampleSubscription().endpoint,
      keys: { p256dh: exampleSubscription().p256dh, auth: exampleSubscription().auth },
    });
    expect(JSON.parse(body ?? "")).toEqual(examplePayload());
    const { signal, ...rest } = options ?? { signal: undefined };
    expect(rest).toEqual({
      vapidDetails: { subject: SUBJECT, publicKey: PUBLIC_KEY, privateKey: PRIVATE_KEY },
      TTL: 86_400,
      urgency: "normal",
      timeout: 15_000,
    });
    expect(signal?.aborted).toBe(false);
  });

  it("passes ttl, urgency and topic", async () => {
    const lib = fakeWebPushLib();
    const t = webPushTransport(vapid(), { lib, clock: fakeClock() });
    await t.send(exampleSubscription(), examplePayload(), {
      ttlS: 0,
      urgency: "high",
      topic: "chat-1",
    });
    expect(lib.calls[0]?.[2]).toMatchObject({ TTL: 0, urgency: "high", topic: "chat-1" });
  });

  it("stays pending until timeoutMs, then times out and aborts the request", async () => {
    const lib = fakeWebPushLib();
    lib.answer("hang");
    const clock = fakeClock();
    const pending = webPushTransport(vapid(), { lib, clock, timeoutMs: 1_000 }).send(
      exampleSubscription(),
      examplePayload(),
    );
    await clock.advance(999);
    expect(await settledYet(pending)).toBe(false);
    await clock.advance(1);
    const r = await pending;
    expect(r.ok ? r.value : r.error.kind).toBe("timeout");
    expect(lib.calls[0]?.[2].signal.aborted).toBe(true);
  });

  it("classifies a lib that throws instead of rejecting", async () => {
    const lib: WebPushLib = {
      sendNotification() {
        throw Object.assign(new Error("boom"), { code: "ECONNREFUSED" });
      },
    };
    const r = await webPushTransport(vapid(), { lib, clock: fakeClock() }).send(
      exampleSubscription(),
      examplePayload(),
    );
    expect(r.ok ? r.value : r.error.kind).toBe("network");
  });

  it("re-vets a stored endpoint with the transport's own allowLocal", async () => {
    const lib = fakeWebPushLib();
    const local = { ...exampleSubscription(), endpoint: "https://localhost:8443/push" };
    const strict = webPushTransport(vapid(), { lib, clock: fakeClock() });
    const loose = webPushTransport(vapid(), { lib, clock: fakeClock(), allowLocal: true });
    expect(await strict.send(local, examplePayload())).toEqual({ ok: true, value: "gone" });
    expect(await loose.send(local, examplePayload())).toEqual({ ok: true, value: "sent" });
    expect(lib.calls).toHaveLength(1);
  });

  it("re-vets a stored endpoint with the transport's own extraHostSuffixes", async () => {
    const lib = fakeWebPushLib();
    const own = { ...exampleSubscription(), endpoint: "https://push.example.org/send/canary" };
    const strict = webPushTransport(vapid(), { lib, clock: fakeClock() });
    const loose = webPushTransport(vapid(), {
      lib,
      clock: fakeClock(),
      extraHostSuffixes: ["push.example.org"],
    });
    expect(await strict.send(own, examplePayload())).toEqual({ ok: true, value: "gone" });
    expect(await loose.send(own, examplePayload())).toEqual({ ok: true, value: "sent" });
    expect(lib.calls).toHaveLength(1);
  });

  it.each([
    ["webPushTransport", () => webPushTransport(vapid(), { extraHostSuffixes: ["org"] })],
    ["fakePushTransport", () => fakePushTransport(undefined, { extraHostSuffixes: ["a b.org"] })],
  ])("%s refuses a malformed extra suffix at construction", (_, make) => {
    expect(make).toThrow(/host suffix/);
  });

  it("encrypts the contract fixture with the real web-push and reports a refused socket as network", async () => {
    // Port 1 on loopback refuses at once; reaching the socket means encryption and signing passed.
    const t = webPushTransport(vapid(), { clock: fakeClock(), allowLocal: true });
    const r = await t.send(
      { ...exampleSubscription(), endpoint: "https://127.0.0.1:1/push/canary" },
      examplePayload(),
    );
    expect(r.ok ? r.value : r.error).toMatchObject({
      kind: "network",
      message: "the send failed: ECONNREFUSED",
      code: "ECONNREFUSED",
    });
  });

  it("reads a Retry-After date against the transport's clock", async () => {
    const lib: WebPushLib = {
      sendNotification: () =>
        Promise.resolve({ statusCode: 503, retryAfter: "Wed, 21 Oct 2015 07:28:00 GMT" }),
    };
    const clock = fakeClock({ now: Date.parse("2015-10-21T07:27:00Z") });
    const r = await webPushTransport(vapid(), { lib, clock }).send(
      exampleSubscription(),
      examplePayload(),
    );
    expect(r.ok ? r.value : r.error).toMatchObject({
      status: 503,
      retryable: true,
      retryAfterMs: 60_000,
    });
  });

  it("logs a refusal by host only", async () => {
    const logger = memoryLogger();
    const t = webPushTransport(vapid(), { lib: fakeWebPushLib(), clock: fakeClock(), logger });
    await t.send(
      { ...exampleSubscription(), endpoint: "https://push.example.com/secret-path" },
      examplePayload(),
    );
    const text = JSON.stringify(logger.lines);
    expect(text).toContain("push.endpoint_refused");
    expect(text).toContain("push.example.com");
    expect(text).not.toContain("secret-path");
  });
});

describe("retryAfterMs", () => {
  const now = Date.parse("2015-10-21T07:28:00Z");
  it.each([
    ["30", 30_000],
    [" 0 ", 0],
    ["Wed, 21 Oct 2015 07:28:30 GMT", 30_000],
    ["Wed, 21 Oct 2015 07:00:00 GMT", 0],
    [undefined, undefined],
    ["", undefined],
    ["-5", undefined],
    ["1.5", undefined],
    ["2015-10-21", undefined],
    ["soon", undefined],
  ])("reads %j as %j", (header, ms) => {
    expect(retryAfterMs(header, now)).toBe(ms);
  });
});

const socketError = (code: string) => Object.assign(new Error(code), { code });

describe("classifyThrown", () => {
  it.each([
    "DEPTH_ZERO_SELF_SIGNED_CERT",
    "SELF_SIGNED_CERT_IN_CHAIN",
    "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
    "CERT_HAS_EXPIRED",
    "ERR_TLS_CERT_ALTNAME_INVALID",
  ])("classifies a refused certificate (%s) as certificate with its code", (code) => {
    const r = classifyThrown(socketError(code));
    expect(r.ok ? r.value : r.error).toMatchObject({ kind: "certificate", code });
    expect(r.ok ? "" : r.error.message).toContain("NODE_EXTRA_CA_CERTS");
  });

  it("keeps the code of any other socket failure on network", () => {
    const r = classifyThrown(socketError("ECONNRESET"));
    expect(r.ok ? r.value : r.error).toMatchObject({ kind: "network", code: "ECONNRESET" });
  });

  it("reads web-push's WebPushError headers for Retry-After", () => {
    const e = Object.assign(new Error("Received unexpected response code"), {
      statusCode: 429,
      headers: { "retry-after": "12" },
    });
    expect(classifyThrown(e, 0)).toMatchObject({ ok: false, error: { retryAfterMs: 12_000 } });
  });
});

const details = (endpoint: string) => ({
  endpoint,
  method: "POST",
  headers: { TTL: "60" },
  body: Buffer.from("cipher"),
});

describe("postForStatus", () => {
  let server: Server | undefined;
  afterEach(async () => {
    server?.closeAllConnections();
    await new Promise((r) => server?.close(r));
    server = undefined;
  });

  /** A local push service whose handler runs per request; resolves with its endpoint. */
  const serve = async (handle: Parameters<typeof createServer>[1]): Promise<string> => {
    server = createServer(handle);
    await new Promise<void>((r) => server?.listen(0, "127.0.0.1", r));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("no port");
    return `http://127.0.0.1:${address.port}/push/abc`;
  };

  it("answers with the status once the headers arrive, without waiting for a dripping body", async () => {
    let body = "";
    const endpoint = await serve((req, res) => {
      req.on("data", (c: Buffer) => {
        body += c.toString();
      });
      req.on("end", () => {
        res.writeHead(201);
        res.write("a");
        // The rest of the body never comes.
      });
    });
    const r = await postForStatus(
      details(endpoint),
      { timeout: 60_000, signal: new AbortController().signal },
      httpRequest,
    );
    expect(r).toEqual({ statusCode: 201 });
    expect(body).toBe("cipher");
  });

  it("answers with the Retry-After header when the push service sends one", async () => {
    const endpoint = await serve((req, res) => {
      req.resume();
      req.on("end", () => res.writeHead(429, { "retry-after": "30" }).end());
    });
    const signal = new AbortController().signal;
    expect(
      await postForStatus(details(endpoint), { timeout: 60_000, signal }, httpRequest),
    ).toEqual({ statusCode: 429, retryAfter: "30" });
  });

  it("answers a refusal with its status too", async () => {
    const endpoint = await serve((req, res) => {
      req.resume();
      req.on("end", () => res.writeHead(410).end("gone"));
    });
    const signal = new AbortController().signal;
    expect(
      await postForStatus(details(endpoint), { timeout: 60_000, signal }, httpRequest),
    ).toEqual({ statusCode: 410 });
  });

  it("rejects with Socket timeout when the socket idles, and with the reason on abort", async () => {
    const endpoint = await serve((req) => req.resume());
    const signal = new AbortController().signal;
    await expect(
      postForStatus(details(endpoint), { timeout: 50, signal }, httpRequest),
    ).rejects.toThrow("Socket timeout");
    const abort = new AbortController();
    const pending = postForStatus(
      details(endpoint),
      { timeout: 60_000, signal: abort.signal },
      httpRequest,
    );
    abort.abort();
    await expect(pending).rejects.toThrow();
  });
});
