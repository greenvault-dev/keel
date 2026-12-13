---
"@keel-kit/http-guard": minor
---

First release of http-guard: request guards on the platform Request. The client address behind trusted proxies given as CIDRs, rate keys with IPv6 widened to /64, a cross-site check that refuses same-site requests, a host pin, a JSON content-type check, a server-side embed allowlist, request ids, the HTTP failure kinds and the error catalog. `./hono` adds the `guard`, `embed`, `rateLimit` and `errorHandler` middleware, `./node` converts node:http requests and responses, and `./testing` holds the client-address and origin tables as contracts. A request without valid credentials is refused as `unauthorized` (401), the name the other HTTP failure sets in keel use. The root also exports `isIpLiteral`, `readCappedText` (the request body as text under a byte cap, refusing a declared or streamed excess as `body_too_large`) and a `subdomains: false` option of `isLoopbackHost` for callers that connect by name.
