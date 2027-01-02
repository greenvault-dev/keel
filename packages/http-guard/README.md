# @keel-kit/http-guard

## Purpose

Request guards on the platform `Request` and `Headers`: the client address behind proxies the app lists by
CIDR, rate keys with IPv6 widened to /64, rate-limit middleware over base's RateLimiter, a cross-site check
that refuses same-site requests, a host pin, a JSON content-type check, a server-side embed allowlist and
request ids. It owns the HTTP failure kinds and the catalog that maps any failure to a status and result/http's
`ErrorBody`. `./hono` binds the guards as middleware; `./node` converts node:http's request and response for
handlers mounted without Hono. It never parses cookies: the app (auth) says whether an ambient credential is
present.

## Install

```sh
pnpm add @keel-kit/http-guard @keel-kit/base @keel-kit/result @keel-kit/env @keel-kit/log zod
pnpm add hono                                # only for @keel-kit/http-guard/hono (4.13.24+ or 5)
pnpm add @hono/node-server                   # when serving Hono on node:http, as in the wiring below
pnpm add -D @keel-kit/contract-kit           # only for the contracts in @keel-kit/http-guard/testing
```

Pin exact versions in applications; inside keel these are caret peers. `hono` and `@keel-kit/contract-kit` are
optional peers. Node 22.18 or newer.

| Entry | Platform | What |
|---|---|---|
| `@keel-kit/http-guard` | neutral | trusted proxies, client address, rate keys, origin, embed and host checks, `isLoopbackHost`, `isIpLiteral`, `readCappedText`, `readJson`, the failure sets, `HttpFailures`, the error catalog, request ids |
| `@keel-kit/http-guard/hono` | neutral | `guard`, `embed`, `rateLimit`, `errorHandler`, the `HttpGuardEnv` context type, their option types and constants |
| `@keel-kit/http-guard/node` | node | `peerOf`, `toRequest`, `writeResponse` |
| `@keel-kit/http-guard/testing` | neutral | `clientAddressTable`, `originMatrix` and their contracts |

## API

```ts
// @keel-kit/http-guard
interface TrustedProxies { has(address: string): boolean }
const TrustedProxyFailures: Failures<{ bad_cidr: { entry } }>;   // type TrustedProxyFailure, alias BadCidr
function parseTrustedProxies(cidrs: readonly string[]): Result<TrustedProxies, TrustedProxyFailure>;   // "::/0" trusts every peer
function clientAddress(headers: Headers, peer: string, trusted: TrustedProxies): string;          // right-to-left walk
function rateKey(address: string): string;   // IPv4 as is; IPv6 (embedded IPv4 tail too) as "prefix::/64"
function isLoopbackHost(host: string, o?: { subdomains?: boolean /* true */ }): boolean;   // false: localhost itself only
function isIpLiteral(host: string): boolean;   // dotted IPv4, or IPv6 bare or in brackets

class LoopbackOriginAllowance { private constructor() }
const NOT_ARMED_REASONS = ["production", "non_loopback_bind"];
const LoopbackFailures: Failures<{ not_armed: { reason: NotArmedReason } }>;   // type LoopbackFailure, alias NotArmed
function allowLoopbackOrigins(o: { mode: RuntimeMode; bindHost: string }): Result<LoopbackOriginAllowance, LoopbackFailure>;
type OriginExpectation = { kind: "request-host" } | { kind: "hosts"; hosts: readonly string[] };
const OriginFailures: Failures<{ same_site; cross_site }>;                       // type OriginFailure
const ORIGIN_PASSES = ["safe_method", "same_origin", "no_ambient_credential"];   // type OriginPass
function checkOrigin(req: Request, o: CheckOriginOptions /* { expect; ambientCredential: boolean; loopback? } */):
  Result<OriginPass, OriginFailure>;
const SAFE_METHODS = ["GET", "HEAD", "OPTIONS"];  function isSafeMethod(method: string): boolean;
interface EmbedPolicy { allowedOrigins: readonly string[]; allowNoOrigin: boolean; allowSameOrigin: boolean }
const EmbedFailures: Failures<{ origin_not_allowed }>;                           // type EmbedFailure, alias OriginNotAllowed
function checkEmbed(req: Request, o: EmbedPolicy): Result<Headers, EmbedFailure>;   // ACAO for a listed origin, always Vary: Origin
function varyOrigin(headers: Headers): void;   // adds Vary: Origin to a refusal, which checkEmbed gives no headers
function checkHost(req: Request, allowedHosts: readonly string[]): boolean;
function isJsonContentType(h: Headers): boolean;

const HttpFailures: Failures<{ unauthorized; forbidden; cross_origin_forbidden; origin_not_allowed; host_forbidden;
  unsupported_content_type; body_too_large; bad_request; malformed_json; invalid_body: { field? };
  rate_limited: { retryAfterSeconds }; not_found; conflict; unavailable; internal }>;   // type HttpFailure, HttpFailureKind
const HTTP_STATUS, HTTP_MESSAGES;     // the status and the fixed message of every kind
function httpFailure(kind): HttpFailure;   // one failure of a payload-free kind with its fixed message
// invalid_body and rate_limited carry a payload: HttpFailures.make("invalid_body", HTTP_MESSAGES.invalid_body, { field })
interface ErrorCatalog<F> { status(f: F): number; response(f: F, o?: { requestId?: string }): Response; handles(v: unknown): v is F }
interface FailureSet<F> { is(value: unknown): value is F }   // what result's Failures gives
function defineErrorCatalog<F extends FailureBase>(failures: FailureSet<F> | readonly FailureSet<F>[],
  status: { [K in F["kind"]]: number }): ErrorCatalog<F>;
const httpErrorCatalog: ErrorCatalog<HttpFailure>;   // defineErrorCatalog(HttpFailures, HTTP_STATUS)
const REQUEST_ID_HEADER = "x-request-id", REQUEST_ID_BYTES = 16;
function requestIdFor(headers: Headers, peerTrusted: boolean, random: Random): string;
const DEFAULT_BODY_LIMIT_BYTES = 1_048_576;
function readCappedText(request: Request, limit: number): Promise<Result<string, BodyTooLarge>>;   // capped body read
function readJson(request: Request, limit: number): Promise<Result<unknown, BodyTooLarge | MalformedJson>>;
function readJson<T>(request: Request, limit: number, schema: z.ZodType<T>):
  Promise<Result<T, BodyTooLarge | MalformedJson | InvalidBody>>;   // invalid_body { field: "items.0.id" }

// @keel-kit/http-guard/hono
interface HttpGuardVariables { requestId; clientAddress; rateKey }   interface HttpGuardEnv { Variables: HttpGuardVariables }
function guard(o: GuardOptions /* { trusted; origin; peer(c): string; random: Random;
  ambientCredential(req): boolean | Promise<boolean>; pinHosts?; loopback?; bodyLimitBytes?; requireJson?;
  runWithContext?; catalog?; logger? } */): MiddlewareHandler<HttpGuardEnv>;
type EmbedResolver = (c) => EmbedPolicy | undefined | Promise<EmbedPolicy | undefined>;
const EMBED_PREFLIGHT = { methods: "GET, POST, OPTIONS", headers: "content-type", maxAgeSeconds: 600 };
function embed(resolve: EmbedResolver, o?: { catalog? }): MiddlewareHandler;
type RateRule = Omit<LimitRule, "key">;   type RateRules = (c, client: { address; rateKey }) => readonly LimitRule[];
function rateLimit(limiter: RateLimiter, rules: readonly RateRule[] | RateRules, o?: { catalog?; logger? }): MiddlewareHandler;
const HTTP_EXCEPTION_KINDS: Record<number, HttpFailureKind>;   // 400 bad_request, 401, 403, 404, 409, 413, 415, 422 invalid_body, 429, 503
const HTTP_EXCEPTION_HEADERS = ["www-authenticate", "proxy-authenticate", "allow", "retry-after"];
function errorHandler(catalog: ErrorCatalog<F>, o?: { logger? }): ErrorHandler;

// @keel-kit/http-guard/node
function peerOf(req: IncomingMessage): string;
function toRequest(req: IncomingMessage, o?: ToRequestOptions /* { bodyLimitBytes?; fallbackHost?; response? } */): Request;
const UNUSABLE_HOST = "unusable-host.invalid";   // the URL host of a request whose named host does not parse
function writeResponse(res: ServerResponse, response: Response, o?: { logger? }): Promise<void>;
```

### Wiring on Hono

```ts
import type { HttpBindings } from "@hono/node-server";
import { Hono } from "hono";
import {
  HTTP_MESSAGES, HttpFailures, httpErrorCatalog, httpFailure, parseTrustedProxies, readJson,
} from "@keel-kit/http-guard";
import { errorHandler, guard, type HttpGuardEnv, rateLimit } from "@keel-kit/http-guard/hono";
import { peerOf } from "@keel-kit/http-guard/node";
import { memoryRateLimiter, systemClock, systemRandom } from "@keel-kit/base";
import { withLogContext } from "@keel-kit/log/context";

const trusted = parseTrustedProxies(env.trustedProxies);   // fail boot on !trusted.ok
const limiter = memoryRateLimiter({ maxKeys: 10_000, whenFull: "evict-oldest", clock: systemClock });
const app = new Hono<HttpGuardEnv & { Bindings: HttpBindings }>();
app.onError(errorHandler(httpErrorCatalog, { logger }));
app.notFound((c) => httpErrorCatalog.response(httpFailure("not_found"), { requestId: c.var.requestId }));
app.get("/healthz", (c) => c.text("ok"));   // probes before guard: no host pin, origin check or request id
app.use(guard({
  trusted: trusted.value, origin: { kind: "request-host" }, pinHosts: ["app.example"],
  peer: (c) => peerOf(c.env.incoming), random: systemRandom,
  ambientCredential: (req) => auth.ambientCredential(req), runWithContext: withLogContext, logger,
}));
app.use("/api/login", rateLimit(limiter, [{ name: "login", limit: 10, windowMs: 60_000 }]));
app.post("/api/notes", async (c) => {
  const body = await readJson(c.req.raw, 64 * 1024, noteSchema);
  if (!body.ok) throw body.error;   // 400 malformed_json or invalid_body, 413 body_too_large
  if (await notes.has(body.value.id))   // a check of the handler's own, answered 422 with the field
    throw HttpFailures.make("invalid_body", HTTP_MESSAGES.invalid_body, { field: "id" });
  return c.json(await notes.add(body.value));
});
```

`httpFailure(kind)` builds only the kinds without a payload. `invalid_body { field? }` and
`rate_limited { retryAfterSeconds }` are built with `HttpFailures.make(kind, HTTP_MESSAGES[kind], payload)`,
as above; spreading `httpFailure` and adding the field does not typecheck.

Routes registered before `app.use(guard(...))` run without it: mount health and readiness probes there, so a
probe that dials the pod address is not refused by the host pin and needs no Origin. guard sets no
`Cache-Control` on the answers it lets through; only the catalog's error responses carry `no-store`, so a
handler whose answer must not be cached sets the header itself.

Hono's own `notFound` answers `text/plain`; the `app.notFound` line above answers the catalog's JSON instead.
Read JSON bodies with `readJson`, not `c.req.json()`: hono's parser throws a plain `SyntaxError`, which
errorHandler cannot tell from a bug of the server and answers 500 `internal`. A failure thrown after guard
reaches errorHandler on hono 4 and 5 alike.

On node:http without Hono, `toRequest(req, { response: res })` gives the handler a `Request` (pass the response
so its signal also aborts when the client leaves mid-answer) and `writeResponse(res, response)` writes the answer.

### The order of the checks

- **checkOrigin**: a safe method (GET, HEAD, OPTIONS) passes; no ambient credential passes; with an armed
  allowance a loopback Origin on any port passes; then `Sec-Fetch-Site`: same-origin passes, same-site is
  `same_site`, cross-site is `cross_site`. The browser sets `Sec-Fetch-Site` and a page cannot, so it decides
  even when the Origin names another host. Without it (or with `none`), the Origin, else the Referer, must name
  the request's own host (scheme ignored, for TLS termination; `:80` and `:443` ignored). `Origin: null`, a
  mismatch or neither header is `cross_site`. Under `hosts`, the request host must also be listed.
- **guard**: client address, rate key and request id onto `c.var` and the `X-Request-Id` response header; the
  rest of the chain inside `runWithContext({ requestId })`; host pin (403 `host_forbidden`), origin (403
  `cross_origin_forbidden`), JSON on an unsafe method with a body (415), body cap (413). A body is there when
  `Content-Length` is above 0 or `Transfer-Encoding` is set; without either, only a body sent under a
  `Content-Type` counts, so a bodiless DELETE passes on node:http adapters, which give it a body stream.
- **embed**: an unknown resource is 404; a refused origin 403; an allowed OPTIONS a 204 preflight
  (`GET, POST, OPTIONS`, `content-type`, max-age 600). Every answer carries `Vary: Origin`; only a listed origin
  gets `Access-Control-Allow-Origin`, and nothing ever gets `Access-Control-Allow-Credentials`.
- **rateLimit**: after guard. A refusal is `rate_limited { retryAfterSeconds }`, the base wait rounded up to
  whole seconds (at least 1), sent as both the `Retry-After` header and the body field.
- **errorHandler**: a thrown failure the catalog handles (result's shape check, payload included) is answered
  with its own kind, message and status. The body is result/http's `ErrorBody`: of the payload only
  `retryAfterSeconds` and `field` reach it, so a `quota_exceeded { limit }` answers without `limit`; a field
  the client must see goes into the message or a header the app sets itself. A thrown `Error` is never read as a failure itself, only its `cause`: hono 5 wraps a non-Error throw that
  way, and guard does the same on hono 4, whose `onError` sees only Errors. A hono `HTTPException` keeps its
  status and its `WWW-Authenticate`, `Proxy-Authenticate`, `Allow` and `Retry-After` headers, under the kind of
  `HTTP_EXCEPTION_KINDS` (another 4xx is `bad_request`). Anything else is `internal` (500) with a fixed
  message, logged under `err`, as is an `HTTPException` with an unlisted 5xx status. No thrown message, stack
  or cause reaches a response.
- **toRequest**: an absolute-form target (`GET http://app.example/inbox HTTP/1.1`, as forward proxies send it)
  gives the URL its own host and path, and the Host header is ignored (RFC 9112); the scheme still comes from
  the socket. Only a request that names no host (HTTP/1.0 without Host) is built on `fallbackHost`. A host the
  client named but the URL parser refuses (a port past 65535, `999.1.1.1`, a bracket without an IPv6 address,
  a Host with a path) is built on `UNUSABLE_HOST`, under the never-resolving `.invalid` domain, so a host pin
  refuses it (403 `host_forbidden`) even when `fallbackHost` is pinned; CONNECT, TRACE and TRACK come out as a bodiless Request reporting its
  method. Nothing a client sends makes it throw. `peerOf` returns `""` once node has detached the socket, which
  it does when a request is destroyed (the body cap tripping on a chunked upload, for one).
- **writeResponse**: a Response without a `statusText` (the catalog's, and most others) goes out with node's
  standard reason phrase (`HTTP/1.1 401 Unauthorized`).
- **checkHost**: case-insensitive, `:80` and `:443` ignored; a trailing dot (`app.example.`) is another host and
  is refused unless listed, as the same name with and without the dot can reach different virtual hosts.
- **clientAddress**: a hop that is not an address (`garbage`, an empty list after the commas) ends the walk at
  the trusted proxy right of it, so every client of a proxy that writes such a header shares that proxy's
  address and rate key; fix the proxy rather than trusting the header. `parseTrustedProxies` takes a `/0` (or
  `::/0`) as asked, which believes X-Forwarded-For from anyone who reaches the port: list the proxy range.
  It trims each entry (`" 10.0.0.0/8"`, as a comma-split variable gives it, is `10.0.0.0/8`) and ignores host
  bits under the prefix (`10.0.0.1/8` is `10.0.0.0/8`, the whole /8), so check a prefix length before listing
  it.

- **Loopback and IP literals**: `isLoopbackHost` is the one loopback check in keel. A caller that connects to
  the host by name passes `{ subdomains: false }`, because only the bare name `localhost` resolves to this
  machine on every system resolver (a fully qualified `localhost.` can go to DNS, so it is refused too); a bind
  or origin check keeps the default, which also admits `*.localhost` and one trailing dot.
  `isIpLiteral` tells an address from a name, on a URL hostname (IPv6 in brackets) or a bare address.
- **readJson**: `readCappedText`, then `JSON.parse` (`malformed_json`, an empty body included), then the
  optional zod schema (`invalid_body`, `field` the dotted path of the first issue; for an extra property on a strict object, the path of that property). All three kinds carry their
  fixed message, and the parse or schema error rides along as the cause, which no response shows.
- **readCappedText**: the request body as text under a byte cap, for a handler that reads it itself. A
  `Content-Length` above the cap is refused before anything is read; a body without one goes through `capBody`
  and is cancelled once the count passes the cap. The refusal is `body_too_large`; any other stream failure
  rejects unchanged.

The trusted-proxy list is application configuration, set from a measurement of the deployment's proxy range;
the package ships no default and trusts nothing by default. `DEFAULT_BODY_LIMIT_BYTES` (1 MiB) is an estimate
for JSON APIs, not a measurement.

## Seams

None owned: the RateLimiter is base's (its behaviour is base's `rateLimiterContract`). Passed in: Random (request
ids), the trusted-proxy list, the origin expectation and pinned hosts, the `ambientCredential` callback (answered
by auth), the per-route embed resolver, the peer address source and `runWithContext` (`withLogContext` from
`@keel-kit/log/context`, which needs no pino; `@keel-kit/log/pino` re-exports it).

## Testing

`@keel-kit/http-guard/testing` holds the hostile tables as data, `clientAddressTable` and `originMatrix`, and runs
them as contracts against any implementation or wrapper with the same signature:

```ts
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { checkOrigin, clientAddress, rateKey } from "@keel-kit/http-guard";
import { describeClientAddressConformance, describeOriginConformance } from "@keel-kit/http-guard/testing";

describeClientAddressConformance(() => ({ clientAddress, rateKey }), vitestApi);
describeOriginConformance(() => checkOrigin, vitestApi);
```

The package's own tests add the trusted-proxy parser's refusals, the loopback, embed, host and content-type
tables (with `subdomains: false`), `isIpLiteral`, `readCappedText` (declared length, a streamed body cut off
early, a failing stream), `readJson`, the middleware through `app.request()` with base's `fakeRateLimiter` and through `./node` on a real
server on `127.0.0.1:0`, and `./node` itself against that server.

## Lessons

- A forwarded header is read only behind a configured trusted proxy, given as CIDRs; hop counts trusted the
  rightmost value of anyone who could reach the port.
- The address walk goes right to left and stops at the first hop no trusted proxy wrote; everything left of it
  is client-written.
- Widening IPv6 to /64 has to count an embedded IPv4 tail as two words, or keys shift.
- Origin is compared with the request's own host, and same-site is refused: sibling apps on one registrable
  domain share SameSite cookies.
- `hono/csrf` fires only for form content types; JSON APIs need their own check plus a 415 for non-JSON bodies.
- The embed allowlist is enforced on the server, per embed, and always sends `Vary: Origin`, or a cached
  same-origin answer is reused cross-origin.
- Trust settings are passed in, never module state set at boot.
