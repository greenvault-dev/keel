// http-guard/hono (neutral): the guards as Hono middleware. The only file that imports hono, an optional peer.
import type { LimitRule, Random, RateLimiter } from "@keel-kit/base";
import { type Logger, noopLogger, type RunWithContext } from "@keel-kit/log";
import { type FailureBase, invariant } from "@keel-kit/result";
import type { Context, ErrorHandler, MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { clientAddress, rateKey, type TrustedProxies } from "./address.ts";
import { DEFAULT_BODY_LIMIT_BYTES } from "./body.ts";
import {
  type ErrorCatalog,
  HTTP_MESSAGES,
  type HttpFailure,
  type HttpFailureKind,
  HttpFailures,
  httpErrorCatalog,
  httpFailure,
  REQUEST_ID_HEADER,
  requestIdFor,
} from "./errors.ts";
import {
  checkEmbed,
  checkHost,
  checkOrigin,
  type EmbedPolicy,
  isJsonContentType,
  isSafeMethod,
  type LoopbackOriginAllowance,
  type OriginExpectation,
  varyOrigin,
} from "./origin.ts";

/** What guard() puts on the context, for rateLimit, auth and the app: `c.var.requestId` and so on. */
export interface HttpGuardVariables {
  readonly requestId: string;
  readonly clientAddress: string;
  readonly rateKey: string;
}
/** The Hono Env of an app that runs guard(); auth's Env extends it. */
export interface HttpGuardEnv {
  Variables: HttpGuardVariables;
}

export interface GuardOptions {
  readonly trusted: TrustedProxies;
  readonly origin: OriginExpectation;
  /** The socket peer of the request; on node, `(c) => peerOf(c.env.incoming)` with http-guard/node's peerOf. */
  readonly peer: (c: Context) => string;
  /** Mints request ids. */
  readonly random: Random;
  /** Hosts the server answers to (DNS rebinding pin); every host when left out. */
  readonly pinHosts?: readonly string[];
  /** Whether the request carries a credential the browser adds on its own; asked only for unsafe methods. */
  ambientCredential(req: Request): boolean | Promise<boolean>;
  readonly loopback?: LoopbackOriginAllowance;
  /** Request body cap; default DEFAULT_BODY_LIMIT_BYTES. Infinity turns it off. */
  readonly bodyLimitBytes?: number;
  /** Whether an unsafe-method request with a body must be JSON (415 otherwise); default true. */
  readonly requireJson?: boolean;
  /** Binds the request id to every log line of the request (withLogContext from log/context). */
  readonly runWithContext?: RunWithContext;
  /** Renders guard's refusals; default httpErrorCatalog. */
  readonly catalog?: ErrorCatalog<HttpFailure>;
  readonly logger?: Logger;
}

/**
 * Whether an unsafe-method request carries a body that must be JSON. The framing headers decide first: a
 * Content-Length (above 0 means a body), else a Transfer-Encoding. Without either, only a body sent under a
 * Content-Type counts: node:http adapters give every request but GET and HEAD a body stream, so a bodiless
 * DELETE has a non-null body there and no framing header.
 */
function carriesBody(req: Request): boolean {
  const length = req.headers.get("content-length");
  if (length !== null) return Number(length) > 0;
  if (req.headers.has("transfer-encoding")) return true;
  return req.body !== null && req.headers.has("content-type");
}

/**
 * The request guard, first in the chain. In order: the client address and request id (an incoming id only
 * from a trusted peer) go on c.var and the X-Request-Id response header, and the rest runs inside
 * runWithContext({ requestId }); then the host pin (host_forbidden), the origin check (cross_origin_forbidden),
 * JSON on unsafe methods with a body (unsupported_content_type) and the body cap (body_too_large).
 */
export function guard(o: GuardOptions): MiddlewareHandler<HttpGuardEnv> {
  const catalog = o.catalog ?? httpErrorCatalog;
  const logger = o.logger ?? noopLogger;
  const requireJson = o.requireJson ?? true;
  const limitBytes = o.bodyLimitBytes ?? DEFAULT_BODY_LIMIT_BYTES;
  return async (c, next) => {
    const req = c.req.raw;
    const peer = o.peer(c);
    const address = clientAddress(req.headers, peer, o.trusted);
    const requestId = requestIdFor(req.headers, o.trusted.has(peer), o.random);
    c.set("requestId", requestId);
    c.set("clientAddress", address);
    c.set("rateKey", rateKey(address));
    const refuse = (kind: Parameters<typeof httpFailure>[0], fields?: object): Response => {
      logger.warn("http_guard.refused", { kind, requestId, clientAddress: address, ...fields });
      return catalog.response(httpFailure(kind), { requestId });
    };
    // hono 4 hands only Error instances to onError and rethrows anything else; wrapped here, a failure thrown
    // as a plain object reaches errorHandler (as `cause`) on both majors. hono 5 wraps the same way itself.
    const passOn = async (): Promise<void> => {
      try {
        await next();
      } catch (e) {
        throw e instanceof Error
          ? e
          : new Error("a value that is not an Error was thrown", { cause: e });
      }
    };
    const inner = async (): Promise<Response | undefined> => {
      if (o.pinHosts !== undefined && !checkHost(req, o.pinHosts)) return refuse("host_forbidden");
      if (!isSafeMethod(req.method)) {
        const origin = checkOrigin(req, {
          expect: o.origin,
          ambientCredential: await o.ambientCredential(req),
          ...(o.loopback === undefined ? {} : { loopback: o.loopback }),
        });
        if (!origin.ok) return refuse("cross_origin_forbidden", { reason: origin.error.kind });
        if (requireJson && carriesBody(req) && !isJsonContentType(req.headers))
          return refuse("unsupported_content_type");
      }
      if (Number.isFinite(limitBytes)) {
        const limited = await bodyLimit({
          maxSize: limitBytes,
          onError: () => refuse("body_too_large"),
        })(c, passOn);
        return limited instanceof Response ? limited : undefined;
      }
      await passOn();
      return undefined;
    };
    const run = o.runWithContext;
    const refused = await (run === undefined ? inner() : run({ requestId }, inner));
    const res = refused ?? c.res;
    setHeader(c, res, REQUEST_ID_HEADER, requestId);
    return refused;
  };
}

/** Sets a header on the final response, copying it once when its headers are immutable. */
function setHeader(c: Context, res: Response, name: string, value: string): void {
  try {
    res.headers.set(name, value);
  } catch {
    const copy = new Response(res.body, res);
    copy.headers.set(name, value);
    c.res = copy;
  }
}

function mergeHeaders(c: Context, extra: Headers): void {
  for (const [name, value] of extra) {
    if (name === "vary") {
      try {
        varyOrigin(c.res.headers);
      } catch {
        setHeader(c, c.res, "vary", value);
      }
    } else setHeader(c, c.res, name, value);
  }
}

/** Per-route embed policy; undefined when the route has no embeddable resource (answered 404). */
export type EmbedResolver<E extends HttpGuardEnv = HttpGuardEnv> = (
  c: Context<E>,
) => EmbedPolicy | undefined | Promise<EmbedPolicy | undefined>;

/** The preflight answer embed() gives a listed origin. */
export const EMBED_PREFLIGHT = {
  methods: "GET, POST, OPTIONS",
  headers: "content-type",
  maxAgeSeconds: 600,
} as const;

/**
 * The embed allowlist as middleware, after guard. An unknown resource is not_found; an origin checkEmbed
 * refuses is origin_not_allowed (403); OPTIONS from an allowed origin is a 204 preflight. Every answer, refusals
 * included, carries Vary: Origin; a listed origin gets Access-Control-Allow-Origin, never Allow-Credentials.
 */
export function embed<E extends HttpGuardEnv>(
  resolve: EmbedResolver<E>,
  o?: { readonly catalog?: ErrorCatalog<HttpFailure> },
): MiddlewareHandler<E> {
  const catalog = o?.catalog ?? httpErrorCatalog;
  return async (c, next) => {
    const requestId = c.get("requestId");
    const answer = (kind: "not_found" | "origin_not_allowed"): Response => {
      const res = catalog.response(httpFailure(kind), { requestId });
      varyOrigin(res.headers);
      return res;
    };
    const policy = await resolve(c);
    if (policy === undefined) return answer("not_found");
    const checked = checkEmbed(c.req.raw, policy);
    if (!checked.ok) return answer("origin_not_allowed");
    if (c.req.method === "OPTIONS") {
      const headers = new Headers(checked.value);
      headers.set("access-control-allow-methods", EMBED_PREFLIGHT.methods);
      headers.set("access-control-allow-headers", EMBED_PREFLIGHT.headers);
      headers.set("access-control-max-age", String(EMBED_PREFLIGHT.maxAgeSeconds));
      return new Response(null, { status: 204, headers });
    }
    await next();
    mergeHeaders(c, checked.value);
    return undefined;
  };
}

/** A rule keyed on the client's rate key. */
export type RateRule = Omit<LimitRule, "key">;
/** Rules computed per request, for keys other than the client (an account, a route parameter). */
export type RateRules<E extends HttpGuardEnv = HttpGuardEnv> = (
  c: Context<E>,
  client: { readonly address: string; readonly rateKey: string },
) => readonly LimitRule[];

/**
 * Takes one slot in every rule before the handler runs; base's rate_limited becomes HttpFailures rate_limited
 * with retryAfterSeconds = ceil(retryAfterMs / 1000), at least 1, answered 429 with the same Retry-After.
 * Needs guard() before it. No refund: a success refund is the caller's policy, through the limiter.
 */
export function rateLimit<E extends HttpGuardEnv>(
  limiter: RateLimiter,
  rules: readonly RateRule[] | RateRules<E>,
  o?: { readonly catalog?: ErrorCatalog<HttpFailure>; readonly logger?: Logger },
): MiddlewareHandler<E> {
  const catalog = o?.catalog ?? httpErrorCatalog;
  const logger = o?.logger ?? noopLogger;
  return async (c, next) => {
    const key: unknown = c.get("rateKey");
    const address: unknown = c.get("clientAddress");
    invariant(
      typeof key === "string" && typeof address === "string",
      "rateLimit needs guard() earlier in the chain",
    );
    const concrete =
      typeof rules === "function"
        ? rules(c, { address, rateKey: key })
        : rules.map((r) => ({ ...r, key }));
    if (concrete.length > 0) {
      const taken = await limiter.take(concrete);
      if (!taken.ok) {
        const retryAfterSeconds = Math.max(1, Math.ceil(taken.error.retryAfterMs / 1000));
        const requestId = c.get("requestId");
        logger.warn("http_guard.rate_limited", {
          rule: taken.error.rule,
          retryAfterSeconds,
          requestId,
          clientAddress: address,
        });
        return catalog.response(
          HttpFailures.make("rate_limited", HTTP_MESSAGES.rate_limited, { retryAfterSeconds }),
          { requestId },
        );
      }
    }
    await next();
    return undefined;
  };
}

/**
 * The kind errorHandler names in the body of a hono HTTPException of each status. The answer keeps the
 * exception's own status; a 4xx status not listed is bad_request, a 5xx status not listed is internal.
 */
export const HTTP_EXCEPTION_KINDS: Readonly<Record<number, HttpFailureKind>> = {
  400: "bad_request",
  401: "unauthorized",
  403: "forbidden",
  404: "not_found",
  409: "conflict",
  413: "body_too_large",
  415: "unsupported_content_type",
  422: "invalid_body",
  429: "rate_limited",
  503: "unavailable",
};

/** Headers of an HTTPException's own response that errorHandler carries over to its answer. */
export const HTTP_EXCEPTION_HEADERS = [
  "www-authenticate",
  "proxy-authenticate",
  "allow",
  "retry-after",
] as const;

/** Whole seconds from a Retry-After of delay-seconds form, at least 1; 1 when it is missing or a date. */
function retryAfterOf(res: Response | undefined): number {
  const raw = res?.headers.get("retry-after")?.trim() ?? "";
  return /^\d+$/.test(raw) ? Math.max(1, Number(raw)) : 1;
}

/**
 * app.onError(errorHandler(catalog)). A thrown failure the catalog handles (result's shape check) is answered
 * as such, an HttpFailures failure outside the catalog through httpErrorCatalog; a thrown Error is never taken
 * for a failure itself, only its `cause` (hono 5 wraps a thrown non-Error, and the ./node body cap errors with
 * one). A hono HTTPException keeps its status and the headers in HTTP_EXCEPTION_HEADERS, with the kind of
 * HTTP_EXCEPTION_KINDS and its fixed message; anything else is internal (500) with a fixed message, logged
 * under err with the request id, as is an HTTPException of an unlisted 5xx status. No thrown message, stack
 * or cause reaches the body. A catalog without a kind falls back to httpErrorCatalog for it.
 */
export function errorHandler<F extends FailureBase>(
  catalog: ErrorCatalog<F>,
  o?: { readonly logger?: Logger },
): ErrorHandler {
  const logger = o?.logger ?? noopLogger;
  return (thrown, c) => {
    const raw: unknown = c.get("requestId");
    const requestId = typeof raw === "string" ? raw : undefined;
    const opts = requestId === undefined ? {} : { requestId };
    const render = (f: HttpFailure): Response =>
      catalog.handles(f) ? catalog.response(f, opts) : httpErrorCatalog.response(f, opts);
    const byKind = (kind: HttpFailureKind, given?: HttpFailure): Response =>
      render(
        kind === "rate_limited" || kind === "invalid_body"
          ? (given ?? httpFailure("internal"))
          : httpFailure(kind),
      );
    const cause: unknown = Reflect.get(thrown, "cause");
    for (const candidate of [thrown, cause]) {
      // An Error carrying a kind (a library's own error) is not a failure: its message must not reach the body.
      if (candidate instanceof Error) continue;
      if (catalog.handles(candidate)) return catalog.response(candidate, opts);
      if (HttpFailures.is(candidate)) return byKind(candidate.kind, candidate);
    }
    if (thrown instanceof HTTPException && thrown.status >= 400 && thrown.status <= 599) {
      const status = thrown.status;
      const kind = HTTP_EXCEPTION_KINDS[status] ?? (status < 500 ? "bad_request" : "internal");
      if (kind === "internal") logger.error("http_guard.internal", { err: thrown, requestId });
      const answer =
        kind === "rate_limited"
          ? render(
              HttpFailures.make("rate_limited", HTTP_MESSAGES.rate_limited, {
                retryAfterSeconds: retryAfterOf(thrown.res),
              }),
            )
          : kind === "invalid_body"
            ? render(HttpFailures.make("invalid_body", HTTP_MESSAGES.invalid_body, {}))
            : byKind(kind);
      const headers = new Headers(answer.headers);
      for (const name of HTTP_EXCEPTION_HEADERS) {
        const value = thrown.res?.headers.get(name);
        if (value !== null && value !== undefined && !headers.has(name)) headers.set(name, value);
      }
      return new Response(answer.body, { status, headers });
    }
    logger.error("http_guard.internal", { err: thrown, requestId });
    return byKind("internal");
  };
}
