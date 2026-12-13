import {
  createServer,
  request as httpRequest,
  IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { type AddressInfo, connect, Socket } from "node:net";
import { memoryLogger } from "@keel-kit/log/testing/logger";
import { afterEach, describe, expect, it } from "vitest";
import { checkHost, HttpFailures, httpErrorCatalog, readCappedText } from "../src/index.ts";
import { peerOf, toRequest, UNUSABLE_HOST, writeResponse } from "../src/node.ts";

let server: Server | undefined;
afterEach(async () => {
  const s = server;
  server = undefined;
  if (s === undefined) return;
  const closed = new Promise<void>((resolve) => s.close(() => resolve()));
  s.closeAllConnections();
  await closed;
});

async function serve(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<number> {
  const s = createServer(handler);
  server = s;
  await new Promise<void>((resolve) => s.listen(0, "127.0.0.1", resolve));
  const address: string | AddressInfo | null = s.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  return address.port;
}

interface Raw {
  status: number;
  headers: IncomingMessage["headers"];
  body: string;
}
function send(
  port: number,
  o: { method?: string; path?: string; headers?: Record<string, string | string[]>; body?: string },
): Promise<Raw> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port,
        method: o.method ?? "GET",
        path: o.path ?? "/",
        headers: o.headers,
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (c: string) => (body += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on("error", reject);
    req.end(o.body);
  });
}

/** Sends `text` on a raw connection and resolves with everything the server wrote back before it closed. */
function exchange(port: number, text: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const s = connect(port, "127.0.0.1", () => s.write(text));
    let out = "";
    s.setEncoding("utf8");
    s.on("data", (d: string) => (out += d));
    s.on("error", reject);
    s.on("close", () => resolve(out));
    setTimeout(() => s.destroy(), 2_000).unref();
  });
}

describe("peerOf", () => {
  it("returns the peer, and an empty string once the body cap destroyed the request", async () => {
    let seen: { before: string; after: string; read: string } | undefined;
    const port = await serve((req, res) => {
      const before = peerOf(req);
      const r = toRequest(req, { response: res, bodyLimitBytes: 100 });
      void readCappedText(r, 100).then(async (t) => {
        seen = { before, after: peerOf(req), read: t.ok ? "ok" : t.error.kind };
        if (!t.ok) await writeResponse(res, httpErrorCatalog.response(t.error));
      });
    });
    const body = "x".repeat(200);
    await exchange(
      port,
      `POST / HTTP/1.1\r\nHost: a\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n${body.length.toString(16)}\r\n${body}\r\n0\r\n\r\n`,
    );
    expect(seen?.before).toBe("127.0.0.1");
    expect(seen?.read).toBe("body_too_large");
    // node detaches the socket of a destroyed request, so "" is the answer there, never a throw.
    expect(seen?.after).toBe("");
  });

  it("returns an empty string for a request without a socket", () => {
    const msg = new IncomingMessage(new Socket());
    Object.defineProperty(msg, "socket", { value: null });
    expect(peerOf(msg)).toBe("");
  });
});

describe("toRequest", () => {
  it("builds the URL from Host, keeps repeated headers and the body", async () => {
    let seen: { url: string; cookies: string | null; body: string; peer: string } | undefined;
    const port = await serve((req, res) => {
      const r = toRequest(req);
      void r
        .text()
        .then((body) => {
          seen = { url: r.url, cookies: r.headers.get("x-multi"), body, peer: peerOf(req) };
        })
        .finally(() => res.end());
    });
    await send(port, {
      method: "POST",
      path: "/a?b=1",
      headers: { host: "app.example:8080", "x-multi": ["one", "two"] },
      body: '{"x":1}',
    });
    expect(seen).toEqual({
      url: "http://app.example:8080/a?b=1",
      cookies: "one, two",
      body: '{"x":1}',
      peer: "127.0.0.1",
    });
  });

  it("falls back for a missing Host", async () => {
    let url = "";
    const port = await serve((req, res) => {
      delete req.headers.host;
      url = toRequest(req, { fallbackHost: "fallback.example" }).url;
      res.end();
    });
    await send(port, { headers: {} });
    expect(url).toBe("http://fallback.example/");
  });

  it.each([
    ["a Host with a path", "evil.example/x"],
    ["a Host with userinfo", "user@evil.example"], // leak-ok: a Host header with userinfo, not an address
    ["a port past 65535", "example.com:99999"],
    ["a short port past 65535", "a:99999"],
    ["dotted digits that are no IPv4 address", "999.999.999.999"],
    ["a dotted quad out of range", "999.1.1.1"],
    ["brackets around no IPv6 address", "[abc]"],
    ["brackets around letters", "[zz]"],
    ["an unclosed bracket", "[evil"],
    ["an IPv6 zone", "[fe80::1%eth0]"],
  ])("builds %s on UNUSABLE_HOST, which a pin of fallbackHost refuses", async (_label, host) => {
    let seen: { url: string; pinned: boolean } | undefined;
    const port = await serve((req, res) => {
      const r = toRequest(req, { fallbackHost: "app.example" });
      seen = { url: r.url, pinned: checkHost(r, ["app.example", "localhost"]) };
      res.end();
    });
    await send(port, { headers: { host } });
    expect(seen).toEqual({ url: `http://${UNUSABLE_HOST}/`, pinned: false });
  });

  it("takes host and path from an absolute-form target, ignoring Host", async () => {
    const urls: string[] = [];
    const port = await serve((req, res) => {
      urls.push(toRequest(req, { fallbackHost: "fallback.example" }).url);
      res.end();
    });
    const get = (target: string, host: string): Promise<string> =>
      exchange(port, `GET ${target} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
    await get("http://app.example/inbox?x=1", "app.example");
    await get("HTTP://Other.Example:8080/a", "app.example");
    await get("https://app.example:443/", "evil.example");
    await get("http://app.example", "app.example");
    await get("http://[zz]/x", "app.example");
    expect(urls).toEqual([
      "http://app.example/inbox?x=1",
      "http://other.example:8080/a",
      "http://app.example/",
      "http://app.example/",
      `http://${UNUSABLE_HOST}/`,
    ]);
  });

  it("answers TRACE with a bodiless Request that reports its method", async () => {
    let seen: { method: string; url: string } | undefined;
    const port = await serve((req, res) => {
      const r = toRequest(req);
      seen = { method: r.method, url: r.url };
      res.end();
    });
    await send(port, { method: "TRACE", headers: { host: "app.example" } });
    expect(seen).toEqual({ method: "TRACE", url: "http://app.example/" });
  });

  it("gives an HTTP/1 request without Content-Length or Transfer-Encoding no body", async () => {
    let body: unknown = "unset";
    const port = await serve((req, res) => {
      body = toRequest(req).body;
      res.end();
    });
    await send(port, { method: "DELETE" });
    expect(body).toBeNull();
  });

  it("builds an https URL on a TLS socket", () => {
    const socket = new Socket();
    Object.defineProperty(socket, "encrypted", { value: true });
    const msg = new IncomingMessage(socket);
    msg.method = "GET";
    msg.url = "/x";
    msg.headers = { host: "app.example" };
    msg.rawHeaders = ["Host", "app.example"];
    expect(toRequest(msg).url).toBe("https://app.example/x");
    socket.destroy();
  });

  it("aborts the signal when the client goes away during the upload", async () => {
    let signal: AbortSignal | undefined;
    const aborted = new Promise<void>((resolve) => {
      void serve((req) => {
        signal = toRequest(req).signal;
        signal.addEventListener("abort", () => resolve());
      }).then((port) => {
        const c = connect(port, "127.0.0.1", () => {
          c.write(
            "POST / HTTP/1.1\r\nHost: a.example\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhel",
          );
          setTimeout(() => c.destroy(), 20);
        });
      });
    });
    await aborted;
    expect(signal?.aborted).toBe(true);
  });

  it("with the response, aborts the signal when the client leaves a GET before the answer", async () => {
    let signal: AbortSignal | undefined;
    const aborted = new Promise<void>((resolve) => {
      void serve((req, res) => {
        signal = toRequest(req, { response: res }).signal;
        signal.addEventListener("abort", () => resolve());
      }).then((port) => {
        const c = connect(port, "127.0.0.1", () => {
          c.write("GET / HTTP/1.1\r\nHost: a.example\r\n\r\n");
          setTimeout(() => c.destroy(), 20);
        });
      });
    });
    await aborted;
    expect(signal?.aborted).toBe(true);
  });

  it("leaves the signal alone once the response finished", async () => {
    let signal: AbortSignal | undefined;
    const port = await serve((req, res) => {
      signal = toRequest(req, { response: res }).signal;
      res.end("ok");
    });
    await send(port, {});
    expect(signal?.aborted).toBe(false);
  });

  it("errors the body past the cap with body_too_large", async () => {
    let failure: unknown;
    const port = await serve((req, res) => {
      toRequest(req, { bodyLimitBytes: 8 })
        .text()
        .catch((e: unknown) => {
          failure = e;
        })
        .finally(() => res.end());
    });
    await send(port, { method: "POST", body: "x".repeat(64) });
    expect(failure).toBeInstanceOf(Error);
    const cause: unknown = failure instanceof Error ? failure.cause : undefined;
    expect(HttpFailures.is(cause) && cause.kind).toBe("body_too_large");
  });
});

describe("writeResponse", () => {
  it("writes status, headers, every Set-Cookie and the body", async () => {
    const port = await serve((_req, res) => {
      const headers = new Headers({ "content-type": "text/plain", "x-one": "1" });
      headers.append("set-cookie", "a=1; Path=/");
      headers.append("set-cookie", "b=2; Path=/");
      void writeResponse(res, new Response("hello", { status: 201, headers }));
    });
    const r = await send(port, {});
    expect([r.status, r.body, r.headers["x-one"], r.headers["set-cookie"]]).toEqual([
      201,
      "hello",
      "1",
      ["a=1; Path=/", "b=2; Path=/"],
    ]);
  });

  it("resolves without throwing when the client goes away mid-stream", async () => {
    let finished: Promise<void> | undefined;
    let cancelled = false;
    const port = await serve((_req, res) => {
      const body = new ReadableStream<Uint8Array>({
        pull(c) {
          c.enqueue(new Uint8Array(64 * 1024));
        },
        cancel() {
          cancelled = true;
        },
      });
      finished = writeResponse(res, new Response(body));
    });
    await new Promise<void>((resolve) => {
      const req = httpRequest({ host: "127.0.0.1", port, path: "/" }, (res) => {
        res.once("data", () => {
          req.destroy();
          resolve();
        });
      });
      req.on("error", () => {});
      req.end();
    });
    await expect(finished).resolves.toBeUndefined();
    expect(cancelled).toBe(true);
  });

  it("sends node's standard reason phrase when the Response has no statusText", async () => {
    const port = await serve((req, res) => {
      const response =
        req.url === "/own"
          ? new Response(null, { status: 202, statusText: "Queued" })
          : httpErrorCatalog.response(HttpFailures.make("unauthorized", "no"));
      void writeResponse(res, response);
    });
    const statusLine = async (path: string): Promise<string | undefined> =>
      (await exchange(port, `GET ${path} HTTP/1.1\r\nHost: a\r\nConnection: close\r\n\r\n`)).split(
        "\r\n",
      )[0];
    expect(await statusLine("/")).toBe("HTTP/1.1 401 Unauthorized");
    expect(await statusLine("/own")).toBe("HTTP/1.1 202 Queued");
  });

  it("sends no body to HEAD and keeps the headers", async () => {
    const port = await serve((_req, res) => {
      void writeResponse(res, new Response("hello", { headers: { "x-one": "1" } }));
    });
    const r = await send(port, { method: "HEAD" });
    expect([r.status, r.body, r.headers["x-one"]]).toEqual([200, "", "1"]);
  });

  it("logs a write failure of its own and destroys the response", async () => {
    const logger = memoryLogger();
    let finished: Promise<void> | undefined;
    const port = await serve((_req, res) => {
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new Uint8Array(8));
        },
        pull(c) {
          c.error(new Error("canary-Rd9 upstream broke"));
        },
      });
      finished = writeResponse(res, new Response(body), { logger });
    });
    const outcome = await send(port, {}).then(
      () => "complete",
      () => "reset",
    );
    await finished;
    expect(outcome).toBe("reset");
    expect(logger.lines.find((l) => l.event === "http_guard.write_failed")?.level).toBe("error");
  });
});
