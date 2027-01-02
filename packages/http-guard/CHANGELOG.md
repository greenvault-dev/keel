# @keel-kit/http-guard

## 0.1.0

### Minor Changes

- 5469af0: First release of http-guard: request guards on the platform Request. The client address behind trusted proxies given as CIDRs, rate keys with IPv6 widened to /64, a cross-site check that refuses same-site requests, a host pin, a JSON content-type check, a server-side embed allowlist, request ids, the HTTP failure kinds and the error catalog. `./hono` adds the `guard`, `embed`, `rateLimit` and `errorHandler` middleware, `./node` converts node:http requests and responses, and `./testing` holds the client-address and origin tables as contracts. A request without valid credentials is refused as `unauthorized` (401), the name the other HTTP failure sets in keel use. The root also exports `isIpLiteral`, `readCappedText` (the request body as text under a byte cap, refusing a declared or streamed excess as `body_too_large`) and a `subdomains: false` option of `isLoopbackHost` for callers that connect by name, which admits only the bare name `localhost` (no `*.localhost`, no trailing dot as in `localhost.`). The root also exports `readJson` (a capped body parsed as JSON, refusing it as `malformed_json` and, with a zod schema, as `invalid_body` naming the field) and the `FailureSet` type `defineErrorCatalog` takes. `toRequest` takes the host and path of an absolute-form request target, `peerOf` returns `""` once node has detached the socket, and `writeResponse` sends node's standard reason phrase for a Response without a `statusText`. `toRequest` builds a request whose client-named host does not parse (a port past 65535, `999.1.1.1`, an unclosed bracket) on the new `UNUSABLE_HOST` (`unusable-host.invalid`) rather than on `fallbackHost`, so a host pin refuses it; `fallbackHost` now serves only a request that names no host.

### Patch Changes

- 2183668: Use the auth adapter's ambientCredential callback in the guard setup example.
- cda4090: Add npm keywords and describe the published package in the README.
- Updated dependencies [f94b114]
- Updated dependencies [5469af0]
- Updated dependencies [0279e78]
- Updated dependencies [f94b114]
- Updated dependencies [a221445]
- Updated dependencies [0279e78]
- Updated dependencies [cda4090]
- Updated dependencies [f38e2bf]
- Updated dependencies [5469af0]
- Updated dependencies [5469af0]
- Updated dependencies [68a0f80]
  - @keel-kit/base@0.1.0
  - @keel-kit/env@0.1.0
  - @keel-kit/contract-kit@0.1.0
  - @keel-kit/result@0.1.0
  - @keel-kit/log@0.1.0
