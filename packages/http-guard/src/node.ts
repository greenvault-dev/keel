/// <reference types="node" />
// http-guard/node (node): node:http's request and response to and from the platform Request and Response, for
// handlers mounted on node:http without Hono.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Socket } from "node:net";
import { Readable } from "node:stream";
import { errorCode } from "@keel-kit/base";
import { type Logger, noopLogger } from "@keel-kit/log";
import { invariant } from "@keel-kit/result";
import { capBody, DEFAULT_BODY_LIMIT_BYTES } from "./body.ts";

/**
 * The socket peer address as node reports it; "" when the socket is gone. node detaches the socket (req.socket
 * becomes null, though its type says otherwise) once the request is destroyed, as when toRequest's body cap
 * trips, so this never throws.
 */
export function peerOf(req: IncomingMessage): string {
  const socket: Socket | null = req.socket;
  return socket?.remoteAddress ?? "";
}

export interface ToRequestOptions {
  /**
   * The body cap; default DEFAULT_BODY_LIMIT_BYTES, Infinity for none. Past it the body stream errors with an
   * Error whose `cause` is an HttpFailures body_too_large failure, so reading it rejects and errorHandler
   * answers 413.
   */
  readonly bodyLimitBytes?: number;
  /**
   * The host the URL is built on when the request names no host at all (an HTTP/1.0 request without a Host
   * header); default "localhost". A Host header that is present but unusable never falls back to it: that
   * request is built on UNUSABLE_HOST, so a host pin listing `fallbackHost` still refuses it.
   */
  readonly fallbackHost?: string;
  /**
   * The response of the same exchange. With it the Request's signal also aborts when the client goes away
   * after the request arrived and before the response finished (a GET, a long poll, a stream); without it
   * the signal covers only the upload.
   */
  readonly response?: ServerResponse;
}

/**
 * The host a Request is built on when the client named a host the URL parser refuses (a port past 65535,
 * `999.1.1.1`, a bracket without an IPv6 address, a Host with a path or userinfo, an absolute-form target that
 * does not parse). Under the `.invalid` top-level domain, which never resolves (RFC 6761), so no host pin
 * lists it and an Origin never names it: checkHost refuses the request (403 host_forbidden under guard's
 * pinHosts), and checkOrigin's request-host comparison does not match.
 */
export const UNUSABLE_HOST = "unusable-host.invalid";

const HOST = /^(?:\[[0-9a-fA-F:.]+\]|[A-Za-z0-9.-]+)(?::\d{1,5})?$/;

/** Methods node:http parses but the platform Request refuses; they are carried as a GET reporting its method. */
const FORBIDDEN_METHODS = new Set(["CONNECT", "TRACE", "TRACK"]);

/** An absolute-form request target (RFC 9112 3.2.2), as forward proxies and some clients send. */
const ABSOLUTE_FORM = /^https?:\/\//i;

/**
 * The authority and path of a request target. An absolute-form target names its own host, which a server
 * uses in place of the Host header (RFC 9112 3.2.2); an origin-form target has only the path, and Host names
 * the host. A target that is neither gets a leading slash.
 */
function splitTarget(
  target: string,
  hostHeader: string | undefined,
): { readonly host: string | undefined; readonly path: string } {
  if (ABSOLUTE_FORM.test(target)) {
    if (!URL.canParse(target)) return { host: UNUSABLE_HOST, path: "/" };
    const u = new URL(target);
    return { host: u.host, path: `${u.pathname}${u.search}` };
  }
  return { host: hostHeader, path: target.startsWith("/") ? target : `/${target}` };
}

/** The request URL on `host`, or undefined when the platform URL parser refuses it (a port past 65535, a bad IP). */
function urlOn(scheme: string, host: string, path: string): URL | undefined {
  const text = `${scheme}://${host}${path}`;
  return URL.canParse(text) ? new URL(text) : undefined;
}

/**
 * A Request for `req`. The URL is built from the Host header (or `fallbackHost` when there is none, or
 * UNUSABLE_HOST when it is not a host the URL parser accepts), over https when the socket is TLS; the guards then pin and compare it. An
 * absolute-form target (`GET http://app.example/inbox HTTP/1.1`) gives its own host and path instead, and
 * the Host header is ignored, as RFC 9112 asks; the scheme still comes from the socket.
 * Repeated headers are kept; the body streams under the byte cap, and an HTTP/1 request with neither
 * Content-Length nor Transfer-Encoding has none. CONNECT, TRACE and TRACK, which the platform Request
 * refuses, come out as a bodiless Request whose `method` reports them. The signal aborts when the client goes
 * away before the request completed, and with `response` also before the response finished. Nothing a client
 * sends makes it throw.
 */
export function toRequest(req: IncomingMessage, o?: ToRequestOptions): Request {
  const socket: Socket | null = req.socket;
  const encrypted = socket !== null && "encrypted" in socket && socket.encrypted === true;
  const scheme = encrypted ? "https" : "http";
  const { host, path } = splitTarget(req.url ?? "/", req.headers.host);
  const fallback = o?.fallbackHost ?? "localhost";
  // A host the client named but the parser refuses is never replaced by fallbackHost, which a pin lists.
  const missing = host === undefined || host === "";
  const named = missing ? fallback : HOST.test(host) ? host : UNUSABLE_HOST;
  const url =
    urlOn(scheme, named, path) ??
    (missing ? undefined : urlOn(scheme, UNUSABLE_HOST, path)) ??
    urlOn(scheme, missing ? fallback : UNUSABLE_HOST, "/");
  invariant(url !== undefined, `fallbackHost ${JSON.stringify(fallback)} is not a host`);
  const headers = new Headers();
  for (let i = 0; i + 1 < req.rawHeaders.length; i += 2) {
    const name = req.rawHeaders[i] ?? "";
    // HTTP/2 pseudo-headers are not header fields.
    if (name.startsWith(":")) continue;
    try {
      headers.append(name, req.rawHeaders[i + 1] ?? "");
    } catch {
      // A field the platform Headers refuses (node's lenient parser can let one through) is dropped.
    }
  }
  const controller = new AbortController();
  req.once("close", () => {
    if (!req.complete) controller.abort();
  });
  const res = o?.response;
  res?.once("close", () => {
    if (!res.writableFinished) controller.abort();
  });
  const method = (req.method ?? "GET").toUpperCase();
  if (FORBIDDEN_METHODS.has(method)) {
    const carried = new Request(url, { method: "GET", headers, signal: controller.signal });
    Object.defineProperty(carried, "method", { value: method });
    return carried;
  }
  const limit = o?.bodyLimitBytes ?? DEFAULT_BODY_LIMIT_BYTES;
  const init: RequestInit & { duplex?: "half" } = { method, headers, signal: controller.signal };
  const framed =
    req.httpVersionMajor >= 2 ||
    req.headers["content-length"] !== undefined ||
    req.headers["transfer-encoding"] !== undefined;
  if (method !== "GET" && method !== "HEAD" && framed) {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Readable.toWeb of an IncomingMessage yields bytes
    const web = Readable.toWeb(req) as ReadableStream<Uint8Array>;
    init.body = Number.isFinite(limit) ? capBody(web, limit) : web;
    init.duplex = "half";
  }
  return new Request(url, init);
}

/** Codes of a client that went away mid-response; not an error of the server. */
const GONE = new Set(["EPIPE", "ECONNRESET", "ERR_STREAM_PREMATURE_CLOSE", "ERR_STREAM_DESTROYED"]);

/**
 * Writes `response` to `res`: status (with node's standard reason phrase when the Response has no
 * statusText), headers (every Set-Cookie kept separate) and the body streamed with backpressure. A client that goes away cancels the body and resolves the promise; nothing throws for it.
 */
export async function writeResponse(
  res: ServerResponse,
  response: Response,
  o?: { readonly logger?: Logger },
): Promise<void> {
  const logger = o?.logger ?? noopLogger;
  const cookies = response.headers.getSetCookie();
  const out: Record<string, string | string[]> = {};
  for (const [name, value] of response.headers) if (name !== "set-cookie") out[name] = value;
  if (cookies.length > 0) out["set-cookie"] = cookies;
  // An empty statusText (a Response built without one) leaves node to send the standard reason phrase.
  if (response.statusText === "") res.writeHead(response.status, out);
  else res.writeHead(response.status, response.statusText, out);
  const body = response.body;
  if (body === null || res.req.method === "HEAD") {
    await body?.cancel().catch(() => {});
    await new Promise<void>((resolve) => res.end(resolve));
    return;
  }
  const reader = body.getReader();
  let gone = false;
  const onClose = (): void => {
    if (!res.writableFinished) {
      gone = true;
      reader.cancel().catch(() => {});
    }
  };
  res.once("close", onClose);
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done || gone) break;
      if (!res.write(chunk.value)) {
        await new Promise<void>((resolve) => {
          const done = (): void => {
            res.off("drain", done);
            res.off("close", done);
            resolve();
          };
          res.once("drain", done);
          res.once("close", done);
        });
      }
    }
    if (!gone) await new Promise<void>((resolve) => res.end(resolve));
  } catch (e) {
    const code = errorCode(e);
    if (gone || (code !== undefined && GONE.has(code))) return;
    logger.error("http_guard.write_failed", { err: e });
    res.destroy();
  } finally {
    res.off("close", onClose);
  }
}
