# @keel-kit/http-guard

## Purpose

Request guards on the platform `Request` and `Headers`: the client address behind trusted proxies, rate keys and rate-limit middleware over base's RateLimiter, origin, host and embed checks, and the mapping of failures to the one HTTP error body. `./hono` binds them as middleware, `./node` converts Node's request and response.

## Install

```sh
pnpm add @keel-kit/http-guard
```

Peers: `@keel-kit/base`, `@keel-kit/result`, `@keel-kit/env`, `@keel-kit/log` and `zod`; `hono` for `./hono` only; `@keel-kit/contract-kit` for `./testing` only.

Pin exact versions in applications. Available once keel's packages are published.

## API

| Entry | Platform | What it holds |
|---|---|---|
| `@keel-kit/http-guard` | neutral | Trusted proxies and client address, rate keys, origin, embed and host checks, isLoopbackHost, HttpFailures, the error catalog, request ids |
| `@keel-kit/http-guard/hono` | neutral | guard, embed, rateLimit, errorHandler |
| `@keel-kit/http-guard/node` | node | peerOf, toRequest, writeResponse |
| `@keel-kit/http-guard/testing` | neutral | originMatrix, clientAddressTable |

The full surface is in the package's section of the domain design document; it lands here as the package is built.

## Seams

None owned: the RateLimiter is base's. Clock and Random, the trusted-proxy list, the origin expectation, the `ambientCredential` callback, the embed resolver and `runWithContext` are passed in.

## Testing

The limiter's behaviour is base's `rateLimiterContract`. Table tests cover the client address, origin and embed matrices; the middleware's cases check 429 with Retry-After in whole seconds.

## Lessons

- The client address is read only behind a configured trusted proxy; a forwarded header from anyone else is ignored.
