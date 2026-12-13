import { createServer, get as httpGet, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { type RateLimiter, RateLimiterFailures } from "@keel-kit/base";
import { seededRandom } from "@keel-kit/base/testing/random";
import { fakeRateLimiter } from "@keel-kit/base/testing/rate-limiter";
import type { Fields } from "@keel-kit/log";
import { memoryLogger } from "@keel-kit/log/testing/logger";
import { err } from "@keel-kit/result";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  embed,
  errorHandler,
  type GuardOptions,
  guard,
  type HttpGuardEnv,
  rateLimit,
} from "../src/hono.ts";
import {
  allowLoopbackOrigins,
  defineErrorCatalog,
  type EmbedPolicy,
  HTTP_STATUS,
  HttpFailures,
  httpErrorCatalog,
  parseTrustedProxies,
  REQUEST_ID_HEADER,
  readJson,
} from "../src/index.ts";
import { toRequest, writeResponse } from "../src/node.ts";

const trusted = (() => {
  const r = parseTrustedProxies(["10.0.0.0/8"]);
  if (!r.ok) throw new Error(r.error.message);
  return r.value;
})();

const COOKIE = "session=1";

function app(over?: Partial<GuardOptions>, peer = "10.0.0.2"): Hono<HttpGuardEnv> {
  const a = new Hono<HttpGuardEnv>();
  a.onError(errorHandler(httpErrorCatalog));
  a.use(
    guard({
      trusted,
      origin: { kind: "request-host" },
      peer: () => peer,
      random: seededRandom(1),
      ambientCredential: (req) => (req.headers.get("cookie") ?? "").includes(COOKIE),
      ...over,
    }),
  );
  a.all("/echo", async (c) =>
    c.json({
      requestId: c.var.requestId,
      clientAddress: c.var.clientAddress,
      rateKey: c.var.rateKey,
      body: c.req.method === "POST" ? await c.req.text() : null,
    }),
  );
  return a;
}

const URL_ = "https://app.example/echo";
/** A JSON body's string fields. */
async function fieldsOf(res: Response | string): Promise<Record<string, unknown>> {
  const body: unknown = typeof res === "string" ? JSON.parse(res) : await res.json();
  return typeof body === "object" && body !== null ? { ...body } : {};
}
const errorOf = async (res: Response): Promise<unknown> => (await fieldsOf(res))["error"];

describe("guard", () => {
  it("puts the client address, rate key and request id on the context and the response", async () => {
    const res = await app().request(URL_, {
      headers: {
        "x-forwarded-for": "192.0.2.66, 2001:db8:1:2::9",
        [REQUEST_ID_HEADER]: "upstream-1",
      },
    });
    expect(await res.json()).toEqual({
      requestId: "upstream-1",
      clientAddress: "2001:db8:1:2::9",
      rateKey: "2001:db8:1:2::/64",
      body: null,
    });
    expect(res.headers.get(REQUEST_ID_HEADER)).toBe("upstream-1");
  });

  it("ignores forwarding and request-id headers from an untrusted peer", async () => {
    const res = await app({}, "203.0.113.9").request(URL_, {
      headers: { "x-forwarded-for": "198.51.100.1", [REQUEST_ID_HEADER]: "forged" },
    });
    const body = await fieldsOf(res);
    expect(body["clientAddress"]).toBe("203.0.113.9");
    expect(body["requestId"]).not.toBe("forged");
    expect(res.headers.get(REQUEST_ID_HEADER)).toBe(body["requestId"]);
  });

  it.each([
    ["a sibling subdomain with a cookie", { "sec-fetch-site": "same-site", cookie: COOKIE }, 403],
    ["a foreign Origin with a cookie", { origin: "https://evil.example", cookie: COOKIE }, 403],
    ["no Origin and no Referer with a cookie", { cookie: COOKIE }, 403],
    ["a foreign Origin without a cookie", { origin: "https://evil.example" }, 200],
    ["its own Origin with a cookie", { origin: "https://app.example", cookie: COOKIE }, 200],
  ])("POST from %s answers %i", async (_label, headers, status) => {
    const res = await app().request(URL_, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: "{}",
    });
    expect(res.status).toBe(status);
    if (status === 403) expect(await errorOf(res)).toBe("cross_origin_forbidden");
  });

  it("passes the armed loopback allowance through", async () => {
    const armed = allowLoopbackOrigins({ mode: "development", bindHost: "127.0.0.1" });
    if (!armed.ok) throw new Error("not armed");
    const init = {
      method: "POST",
      headers: {
        origin: "http://localhost:5173",
        cookie: COOKIE,
        "content-type": "application/json",
      },
      body: "{}",
    };
    expect(
      (await app({ loopback: armed.value }).request("http://localhost:3000/echo", init)).status,
    ).toBe(200);
    expect((await app().request("http://localhost:3000/echo", init)).status).toBe(403);
  });

  it.each([
    ["text/plain", 415],
    ["application/x-www-form-urlencoded", 415],
    ["application/json", 200],
  ])("a POST body of %s answers %i", async (type, status) => {
    const res = await app().request(URL_, {
      method: "POST",
      headers: { "content-type": type },
      body: "{}",
    });
    expect(res.status).toBe(status);
  });

  it("lets a non-JSON body through when requireJson is false", async () => {
    const res = await app({ requireJson: false }).request(URL_, {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "x",
    });
    expect(res.status).toBe(200);
  });

  it.each([
    ["https://app.example/echo", 200],
    ["https://evil.example/echo", 403],
    ["https://app.example./echo", 403],
  ])("the host pin answers %s with %i", async (url, status) => {
    const res = await app({ pinHosts: ["app.example"] }).request(url);
    expect(res.status).toBe(status);
    if (status === 403) expect(await errorOf(res)).toBe("host_forbidden");
  });

  it.each([
    [8, 200],
    [9, 413],
  ])("a body of %i bytes under an 8-byte cap answers %i", async (size, status) => {
    const res = await app({ bodyLimitBytes: 8 }).request(URL_, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "1".repeat(size),
    });
    expect(res.status).toBe(status);
    if (status === 413) expect(res.headers.get(REQUEST_ID_HEADER)).not.toBeNull();
  });

  it("runs the rest of the chain inside runWithContext with the request id", async () => {
    const seen: Fields[] = [];
    const res = await app({
      runWithContext: (fields, fn) => {
        seen.push(fields);
        return fn();
      },
    }).request(URL_);
    expect(seen).toEqual([{ requestId: res.headers.get(REQUEST_ID_HEADER) }]);
  });
});

describe("guard, documented edges", () => {
  it("lets a bodiless POST with a cookie from its own Origin through without a content type", async () => {
    const res = await app().request(URL_, {
      method: "POST",
      headers: { origin: "https://app.example", cookie: COOKIE },
    });
    expect(res.status).toBe(200);
  });

  it.each([
    [true, 403],
    [false, 200],
  ])("awaits an async ambientCredential answering %s (%i)", async (answer, status) => {
    const res = await app({ ambientCredential: async () => answer }).request(URL_, {
      method: "POST",
      headers: { origin: "https://evil.example", "content-type": "application/json" },
      body: "{}",
    });
    expect(res.status).toBe(status);
  });

  it("asks ambientCredential only for unsafe methods", async () => {
    let asked = 0;
    const a = app({
      ambientCredential: () => {
        asked += 1;
        return false;
      },
    });
    await a.request(URL_);
    await a.request(URL_, { method: "HEAD" });
    expect(asked).toBe(0);
    await a.request(URL_, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(asked).toBe(1);
  });

  it("turns the body cap off with Infinity", async () => {
    const res = await app({ bodyLimitBytes: Number.POSITIVE_INFINITY }).request(URL_, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "1".repeat(2 * 1_048_576),
    });
    expect(res.status).toBe(200);
  });

  it("renders refusals through its catalog and logs them through its logger", async () => {
    const logger = memoryLogger();
    const catalog = defineErrorCatalog(HttpFailures, { ...HTTP_STATUS, host_forbidden: 421 });
    const res = await app({ pinHosts: ["app.example"], catalog, logger }).request(
      "https://evil.example/echo",
    );
    expect([res.status, await errorOf(res)]).toEqual([421, "host_forbidden"]);
    expect(logger.lines.find((l) => l.event === "http_guard.refused")?.["kind"]).toBe(
      "host_forbidden",
    );
  });

  it("checks the host pin before the origin", async () => {
    const res = await app({ pinHosts: ["app.example"] }).request("https://evil.example/echo", {
      method: "POST",
      headers: { origin: "https://other.example", cookie: COOKIE, "content-type": "text/plain" },
      body: "x",
    });
    expect(await errorOf(res)).toBe("host_forbidden");
  });
});

describe("guard on node:http through ./node", () => {
  let server: Server | undefined;
  afterEach(async () => {
    const s = server;
    server = undefined;
    if (s === undefined) return;
    const closed = new Promise<void>((resolve) => s.close(() => resolve()));
    s.closeAllConnections();
    await closed;
  });

  async function serveApp(a: Hono<HttpGuardEnv>, bodyLimitBytes?: number): Promise<string> {
    const s = createServer((req, res) => {
      const request = toRequest(req, {
        response: res,
        ...(bodyLimitBytes === undefined ? {} : { bodyLimitBytes }),
      });
      void Promise.resolve(a.fetch(request)).then((r) => writeResponse(res, r));
    });
    server = s;
    await new Promise<void>((resolve) => s.listen(0, "127.0.0.1", resolve));
    const address: string | AddressInfo | null = s.address();
    if (address === null || typeof address === "string") throw new Error("no port");
    return `http://127.0.0.1:${address.port}/echo`;
  }

  it.each(["POST", "DELETE", "PUT", "PATCH"])("lets a bodiless %s through", async (method) => {
    const url = await serveApp(app());
    expect((await fetch(url, { method })).status).toBe(200);
  });

  it("still refuses a non-JSON body", async () => {
    const url = await serveApp(app());
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "x",
    });
    expect(res.status).toBe(415);
  });

  it.each(["evil.example", "evil.example:99999", "999.1.1.1", "[evil"])(
    "refuses Host %s under a pin of the default fallbackHost",
    async (host) => {
      const url = new URL(await serveApp(app({ pinHosts: ["localhost"] })));
      const status = await new Promise<number | undefined>((resolve, reject) => {
        httpGet(
          { host: url.hostname, port: url.port, path: url.pathname, headers: { host } },
          (r) => {
            r.resume();
            r.on("end", () => resolve(r.statusCode));
          },
        ).on("error", reject);
      });
      expect(status).toBe(403);
    },
  );

  it("answers a body past the ./node cap with 413", async () => {
    const url = await serveApp(app({ bodyLimitBytes: Number.POSITIVE_INFINITY }), 8);
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "1".repeat(64),
    });
    expect([res.status, await errorOf(res)]).toEqual([413, "body_too_large"]);
  });
});

describe("embed", () => {
  const policies: Record<string, EmbedPolicy> = {
    one: {
      allowedOrigins: ["https://partner.example"],
      allowNoOrigin: true,
      allowSameOrigin: false,
    },
    own: {
      allowedOrigins: [],
      allowNoOrigin: false,
      allowSameOrigin: true,
    },
  };
  const a = new Hono<HttpGuardEnv>();
  a.use(
    "/embed/:id",
    embed(async (c) => {
      await Promise.resolve();
      return policies[c.req.param("id") ?? ""];
    }),
  );
  a.all("/embed/:id", (c) => c.json({ ok: true }));

  it.each([
    ["a listed origin", "https://partner.example", 200, "https://partner.example"],
    ["no Origin with allowNoOrigin", undefined, 200, null],
    ["an unlisted origin", "https://evil.example", 403, null],
    ["Origin null", "null", 403, null],
  ])("GET from %s answers %i with Vary: Origin", async (_label, origin, status, acao) => {
    const res = await a.request("https://app.example/embed/one", {
      headers: origin === undefined ? {} : { origin },
    });
    expect(res.status).toBe(status);
    expect(res.headers.get("vary")).toBe("Origin");
    expect(res.headers.get("access-control-allow-origin")).toBe(acao);
    expect(res.headers.has("access-control-allow-credentials")).toBe(false);
  });

  it.each([
    ["its own origin", "https://app.example", 200],
    ["a foreign origin", "https://partner.example", 403],
  ])(
    "with allowSameOrigin, GET from %s answers %i with Vary and no ACAO",
    async (_l, origin, status) => {
      const res = await a.request("https://app.example/embed/own", { headers: { origin } });
      expect(res.status).toBe(status);
      expect(res.headers.get("vary")).toBe("Origin");
      expect(res.headers.get("access-control-allow-origin")).toBeNull();
    },
  );

  it("answers an unknown resource 404 with Vary", async () => {
    const res = await a.request("https://app.example/embed/none", {
      headers: { origin: "https://partner.example" },
    });
    expect([res.status, res.headers.get("vary")]).toEqual([404, "Origin"]);
  });

  it.each([
    ["https://partner.example", 204],
    ["https://evil.example", 403],
  ])("a preflight from %s answers %i", async (origin, status) => {
    const res = await a.request("https://app.example/embed/one", {
      method: "OPTIONS",
      headers: { origin },
    });
    expect(res.status).toBe(status);
    expect(res.headers.get("vary")).toBe("Origin");
    expect(res.headers.get("access-control-allow-methods")).toBe(
      status === 204 ? "GET, POST, OPTIONS" : null,
    );
  });
});

function limited(): { a: Hono<HttpGuardEnv>; limiter: ReturnType<typeof fakeRateLimiter> } {
  const limiter = fakeRateLimiter();
  const b = new Hono<HttpGuardEnv>();
  b.onError(errorHandler(httpErrorCatalog));
  b.use(
    guard({
      trusted,
      origin: { kind: "request-host" },
      peer: (c) => c.req.header("x-test-peer") ?? "",
      random: seededRandom(2),
      ambientCredential: () => false,
    }),
  );
  b.use(rateLimit(limiter, [{ name: "burst", limit: 2, windowMs: 1100 }]));
  b.get("/", (c) => c.text("ok"));
  return { a: b, limiter };
}

describe("rateLimit", () => {
  it("answers 429 with Retry-After in whole seconds, rounded up, and the same number in the body", async () => {
    const { a, limiter } = limited();
    const get = (peer: string): Promise<Response> =>
      Promise.resolve(a.request("https://app.example/", { headers: { "x-test-peer": peer } }));
    expect((await get("2001:db8::1")).status).toBe(200);
    expect((await get("2001:db8::2")).status).toBe(200);
    const refused = await get("2001:db8::3");
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe("2");
    expect(await refused.json()).toMatchObject({ error: "rate_limited", retryAfterSeconds: 2 });
    expect((await get("2001:db8:0:1::1")).status).toBe(200);
    await limiter.clock.advance(1100);
    expect((await get("2001:db8::3")).status).toBe(200);
  });

  it("never answers Retry-After 0", async () => {
    const refusing: RateLimiter = {
      take: () =>
        Promise.resolve(
          err(RateLimiterFailures.make("rate_limited", "full", { rule: "r", retryAfterMs: 0 })),
        ),
      refund: () => Promise.resolve(),
    };
    const a = new Hono<HttpGuardEnv>();
    a.use(
      guard({
        trusted,
        origin: { kind: "request-host" },
        peer: () => "198.51.100.1",
        random: seededRandom(4),
        ambientCredential: () => false,
      }),
    );
    a.use(rateLimit(refusing, [{ name: "r", limit: 1, windowMs: 1000 }]));
    a.get("/", (c) => c.text("ok"));
    const res = await a.request("https://app.example/");
    expect([res.status, res.headers.get("retry-after")]).toEqual([429, "1"]);
  });

  it("keys per-request rules with the client", async () => {
    const limiter = fakeRateLimiter();
    const a = new Hono<HttpGuardEnv>();
    a.use(
      guard({
        trusted,
        origin: { kind: "request-host" },
        peer: () => "198.51.100.1",
        random: seededRandom(3),
        ambientCredential: () => false,
      }),
    );
    a.use(
      rateLimit(limiter, (c, client) => [
        { name: "per-path", key: `${client.rateKey} ${c.req.path}`, limit: 1, windowMs: 1000 },
      ]),
    );
    a.get("*", (c) => c.text("ok"));
    expect((await a.request("https://app.example/a")).status).toBe(200);
    expect((await a.request("https://app.example/b")).status).toBe(200);
    expect((await a.request("https://app.example/a")).status).toBe(429);
  });

  it("fails loudly without guard before it", async () => {
    const a = new Hono();
    a.onError(errorHandler(httpErrorCatalog));
    a.use(rateLimit(fakeRateLimiter(), [{ name: "r", limit: 1, windowMs: 1000 }]));
    a.get("/", (c) => c.text("ok"));
    expect((await a.request("https://app.example/")).status).toBe(500);
  });
});

describe("errorHandler", () => {
  const logger = memoryLogger();
  const a = new Hono<HttpGuardEnv>();
  a.onError(errorHandler(httpErrorCatalog, { logger }));
  // guard first, as documented: it hands plain-object throws on as an Error's cause, which hono 4 needs.
  a.use(
    guard({
      trusted,
      origin: { kind: "request-host" },
      peer: () => "198.51.100.1",
      random: seededRandom(5),
      ambientCredential: () => false,
    }),
  );
  a.get("/boom", () => {
    throw new Error("canary-Hk2v secret detail");
  });
  a.get("/failure", () => {
    throw HttpFailures.make("conflict", "already taken", {}, new Error("canary-Hk2v cause"));
  });
  a.get("/plain", () => {
    // oxlint-disable-next-line typescript/only-throw-error -- a failure thrown as a plain object
    throw HttpFailures.make("not_found", "no such thing");
  });
  a.get("/exception", () => {
    throw new HTTPException(401, { message: "canary-Hk2v from hono" });
  });
  a.get("/leak", () => {
    throw Object.assign(new Error("canary-Hk2v password"), { kind: "conflict" });
  });
  a.get("/no-retry", () => {
    // oxlint-disable-next-line typescript/only-throw-error -- a malformed failure thrown as a plain object
    throw { kind: "rate_limited", message: "canary-Hk2v" };
  });
  a.get("/wrapped", () => {
    throw new Error("canary-Hk2v wrapper", { cause: HttpFailures.make("conflict", "taken") });
  });

  it.each([
    ["/boom", 500, "internal"],
    ["/failure", 409, "conflict"],
    ["/plain", 404, "not_found"],
    ["/exception", 401, "unauthorized"],
    ["/leak", 500, "internal"],
    ["/no-retry", 500, "internal"],
    ["/wrapped", 409, "conflict"],
  ])("%s answers %i %s without the thrown text", async (path, status, kind) => {
    const res = await a.request(`https://app.example${path}`);
    expect(res.status).toBe(status);
    const text = await res.text();
    expect(text).not.toContain("canary-Hk2v");
    expect((await fieldsOf(text))["error"]).toBe(kind);
    expect(res.headers.get(REQUEST_ID_HEADER)).not.toBeNull();
  });

  it("logs an unknown throw under err", async () => {
    await a.request("https://app.example/boom");
    const line = logger.lines.find((l) => l.event === "http_guard.internal");
    expect(line?.level).toBe("error");
    expect(line?.["err"]).toBeDefined();
  });
});

describe("a JSON body read with readJson behind guard", () => {
  const logger = memoryLogger();
  const a = new Hono<HttpGuardEnv>();
  a.onError(errorHandler(httpErrorCatalog, { logger }));
  a.use(
    guard({
      trusted,
      origin: { kind: "request-host" },
      peer: () => "198.51.100.1",
      random: seededRandom(6),
      ambientCredential: () => false,
    }),
  );
  a.post("/echo", async (c) => {
    const body = await readJson(c.req.raw, 1024, z.object({ name: z.string() }));
    // oxlint-disable-next-line typescript/only-throw-error -- a failure thrown as a plain object, as documented
    if (!body.ok) throw body.error;
    return c.json(body.value);
  });
  const post = (body: string): Promise<Response> =>
    Promise.resolve(
      a.request("https://app.example/echo", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      }),
    );

  it("answers a malformed body 400 malformed_json and a misfit 400 invalid_body, logging no error", async () => {
    const bad = await post('{"a":');
    expect(bad.status).toBe(400);
    expect((await fieldsOf(await bad.text()))["error"]).toBe("malformed_json");
    const misfit = await post('{"name":1}');
    expect(misfit.status).toBe(400);
    const fields = await fieldsOf(await misfit.text());
    expect([fields["error"], fields["field"]]).toEqual(["invalid_body", "name"]);
    expect(await (await post('{"name":"a"}')).json()).toEqual({ name: "a" });
    expect(logger.lines.filter((l) => l.level === "error")).toEqual([]);
  });
});

describe("errorHandler with hono HTTPException", () => {
  const logger = memoryLogger();
  const a = new Hono();
  a.onError(errorHandler(httpErrorCatalog, { logger }));
  a.get("/:status", (c) => {
    const status = Number(c.req.param("status"));
    const headers = new Headers({
      "www-authenticate": 'Bearer realm="api"',
      "retry-after": "7",
      allow: "GET",
      "x-other": "dropped",
    });
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the route only receives the statuses below
    throw new HTTPException(status as 400, {
      res: new Response("canary-Hk2v", { status, headers }),
    });
  });

  it.each([
    [400, "bad_request"],
    [401, "unauthorized"],
    [405, "bad_request"],
    [408, "bad_request"],
    [422, "invalid_body"],
    [429, "rate_limited"],
    [503, "unavailable"],
    [502, "internal"],
  ])("keeps status %i and names it %s", async (status, kind) => {
    const res = await a.request(`https://app.example/${status}`);
    expect(res.status).toBe(status);
    const text = await res.text();
    expect(text).not.toContain("canary-Hk2v");
    expect((await fieldsOf(text))["error"]).toBe(kind);
    expect(res.headers.get("x-other")).toBeNull();
  });

  it("carries WWW-Authenticate and Allow over, and takes Retry-After from the exception", async () => {
    const unauth = await a.request("https://app.example/401");
    expect(unauth.headers.get("www-authenticate")).toBe('Bearer realm="api"');
    expect((await a.request("https://app.example/405")).headers.get("allow")).toBe("GET");
    const tooMany = await a.request("https://app.example/429");
    expect(tooMany.headers.get("retry-after")).toBe("7");
    expect(await tooMany.json()).toMatchObject({ retryAfterSeconds: 7 });
  });

  it("logs only the 5xx it cannot name", async () => {
    const before = logger.lines.length;
    await a.request("https://app.example/429");
    await a.request("https://app.example/503");
    expect(logger.lines.length).toBe(before);
    await a.request("https://app.example/502");
    expect(logger.lines.at(-1)?.event).toBe("http_guard.internal");
  });
});
