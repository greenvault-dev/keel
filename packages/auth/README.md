# @keel-kit/auth

## Purpose

Accounts and revocable sessions for small apps. The neutral API takes Fetch requests and returns typed results. The app supplies roles, a trusted audience resolver, its login policy and the delivery channel for magic links.

## Install

Use Node 22.18 or later with an injected AuthCrypto. The built-in nodeAuthCrypto() adapter needs Node 24.7 or later for Argon2id. Install the peers for the adapters you use.

```sh
pnpm add @keel-kit/auth @keel-kit/base @keel-kit/env @keel-kit/result @keel-kit/http-guard @keel-kit/log @keel-kit/lifecycle zod
pnpm add @keel-kit/sqlite-kit hono
```

For Postgres install `@keel-kit/pg-kit`. A test suite running the contracts needs `@keel-kit/contract-kit`.

## API

For a single-process SQLite service, open a writable database and apply migrations before serving. The application owns the connection and closes it on shutdown. These lifetimes and rate limits are examples.

```ts
import { createAuth, sessionCookieSpec } from "@keel-kit/auth";
import { nodeAuthCrypto } from "@keel-kit/auth/node";
import { openAuthDatabase, sqliteAuthStores, authSqliteMigrations } from "@keel-kit/auth/stores/sqlite";
import { systemClock, systemRandom, memoryRateLimiter } from "@keel-kit/base";
import { migrate } from "@keel-kit/sqlite-kit";

const opened = await openAuthDatabase({
  path: "accounts.db", busyTimeoutMs: 1000, foreignKeys: true, synchronous: "FULL",
});
if (!opened.ok) throw new Error(opened.error.message);
const db = opened.value;
const migrated = migrate(db, authSqliteMigrations);
if (!migrated.ok) throw new Error(migrated.error.message);
const clock = systemClock();
const auth = createAuth({
  roles: ["member", "admin"],
  stores: sqliteAuthStores(db),
  crypto: nodeAuthCrypto(),
  clock,
  random: systemRandom,
  limiter: memoryRateLimiter({ clock, maxKeys: 10000, whenFull: "deny" }),
  credentialPolicy: { passwordAfterPasskey: "refuse", recovery: false },
  sessions: {
    default: { idleTtlMs: 3600000, absoluteTtlMs: 86400000, touchThrottleMs: 60000 },
    byMethod: { device: { idleTtlMs: null, absoluteTtlMs: 2592000000, touchThrottleMs: 60000 } },
  },
  http: { cookie: sessionCookieSpec({ baseName: "session", scope: { kind: "host" } }) },
});
```

The browser client sends the cookie automatically on the app origin. From the browser, call `await client.login({ identifier, password })` with strings, then `await client.session()` and `await client.logout()`. For a native app, the trusted server instead calls `await auth.loginWithPassword({ identifier, password: new Secret(password), rateKey, carrier: "bearer" })` with `Secret` from `@keel-kit/env`. On success, the app sends `value.token` in the Authorization header with the Bearer scheme.

The CLI and `listSessions` show `expiresAt` in epoch milliseconds, taking the earliest current idle, absolute, explicit and parent deadline. A touch can extend the idle deadline. Only a session without any deadline shows null.

- **Bootstrap** with `authEnv("AUTH_")` from the root. When configured, its `bootstrap` group provides `IDENTIFIER` and secret `PASSWORD`. Call `auth.accounts.ensure({ identifier, password, role })` with that secret. A changed password invalidates the account's sessions and outstanding links. Repeating the same inputs preserves the hash and sessions. Use `setPasskeyCount` when enrolment changes. With password retirement enabled, only an explicit recovery window or removal of the last passkey restores password login.
- **Credentials** enter `loginWithPassword` as an env `Secret` with a trusted `rateKey`. Default limits per minute are 30 per source, 15 per identifier and 5 per pair. Success refunds all three. The Node adapter uses Argon2id with 19 MiB, two passes, one lane and at most two concurrent operations by default. To upgrade legacy `scrypt$<16-byte salt hex>$<64-byte key hex>` records with N=16384, r=8 and p=1, pass `legacy: [scryptLegacy]`.
- **Requests** go through `auth.authenticate(req)`. Use `auth.ambientCredential` with http-guard. Pin allowed hosts there before deriving an audience from a host. Set `http.audienceOf` and supply the matching audience when minting sessions. An omitted audience matches only an unbound session. Recheck a stream with `auth.validate(token, { touch: false, audience })`. Only trusted server code may call `mintSession` or `capabilities.mint`. Imported tokens are fresh 32-byte base64url values without a bearer prefix. Never log tokens or serialize a cookie grant to a client.
- **Cookies** use HttpOnly, SameSite=Lax and Path=/. Host cookies use the secure `__Host-` prefix. Domain cookies require HTTPS. Pass previous scopes in `alsoClear` on migration. Loopback cookies permit local HTTP. Only development and test modes can arm a bypass, with a loopback bind and cookie and no public origin. Pass the same cookie object to `armDevBypass` and `createAuth`. Keep the listener off public proxies.
- **Hono** mounts `app.route("/auth", authRoutes(auth))` after http-guard. The routes check same-origin writes, issue an HttpOnly cookie on `POST /login`, read `GET /session` and revoke on `POST /logout`. Protect other routes with `mount(auth)` and `requireSession()` or `requireRole("admin")`. The app uses `AuthEnv` from `./hono`. The matching `./browser` client is `createAuthClient({ baseUrl: "/auth", fetch })` with `login`, `session` and `logout` returning results. Wire schemas live at `./contract`.
- **Magic links** require `magicLinks: { ttlMs, maxLivePerIdentifier, signup }`. Choose 1 to 3 live links. For `"claim"`, select a low-privilege `signupRole` when several roles exist. Rate-limit issue requests. Call `auth.magicLinks.issue(identifier, audience)`. Return only `ticket` to the requester even on refusal. Deliver a non-null `delivery` secret only to the identifier's verified channel. Require explicit confirmation that the person intends to sign in on the requesting device before redemption. Never redeem on a GET or email preview. Redeeming a reusable link via `redeem(token, "cookie")` also approves one bearer for `poll(ticket)`. Bind the polling secret to the initiating device. The default 512-entry handoff store is process-local. Multiple replicas need shared handoffs and rate limits.
- **Loopback links** are one-use secrets. Expose `loopbackLinks.redeem` only on a trusted local listener. The default lifetime is one minute.
- **Operations** register `maintenance()` and `lockoutCheck()` with lifecycle. The latter warns without gating readiness. The `./cli` entry exports `runAuthCli(auth, argv, { readPassword, write, error })`. Pass arguments without the executable and read passwords as secrets from a hidden prompt. Commands are `list`, `create IDENTIFIER ROLE`, `ensure IDENTIFIER ROLE`, `password ID`, `role ID ROLE`, `disable ID`, `enable ID`, `sessions ID`, `revoke ID SESSION`, `revoke-all ID` and `loopback ID`. The last emits a sensitive one-use token.

## Seams

Device pairing uses the same revision checks as auth. The root exports recordFactory and recordDdl for adapters with their own named tables, with pgRecordQuery from `./pg`, sqliteRecordQuery from `./stores/sqlite` or memoryRecords from `./testing/auth-stores`. A successful replacement must advance the revision. For a configured session, pass the same unprefixed Secret used at mint time to `auth.validateImportedBearer`. Auth applies the bearer prefix and checks without refreshing the session.

`AuthStores` uses immutable row keys, unique lookups and conditional writes and deletes by revision. Accounts, sessions and links are canonical. Sessions and links store token hashes only. An account epoch invalidates prior credentials in one write. Maintenance scans the tables and removes stale rows. This design targets small installations.

SQLite retries short busy errors. Merge its migration into the app's ordered migration list when sharing a database. On Postgres apply `authPgMigrations(schema)` through pg-kit to an existing schema, then use `pgAuthStores(db, { schema, run })`. The default schema is public. `run` wraps each statement in the app's access scope. Define grants and policies on `AUTH_TABLES` in the app. Keep lookup visibility consistent across reads and writes.

`AuthCrypto`, `HandoffStore`, time, secure randomness, limiter and optional logger are injected. The app owns identifier normalization, role resolution and delivery. A custom normalizer must be idempotent.

## Testing

`./testing` exports `describeAuthStoresConformance`, `describeAuthCryptoConformance` and `describeHandoffStoreConformance`. Pass a fresh factory, a contract-kit runner and optional run options. Give handoff subjects capacity one. The corresponding `./testing/auth-stores`, `./testing/auth-crypto` and `./testing/handoff-store` entries provide memory stores and test crypto. Never use the fake crypto in production.

## Lessons

A rolling lifetime alone lets a busy session last forever. The absolute deadline still applies after a touch. A capability checks its parent on every use, so expiration and revocation also reach children. A polling handoff stores an approval and mints the bearer only when collected.
