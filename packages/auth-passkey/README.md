# @keel-kit/auth-passkey

## Purpose

Enroll passkeys for authenticated accounts and sign in with discoverable credentials. The account comes from the verified credential and matching user handle. No account list is sent to the browser.

## Install

Install `@keel-kit/auth-passkey` and its peers. Add Hono and http-guard for the HTTP routes, pg-kit or sqlite-kit for persistence, and contract-kit for conformance tests. SimpleWebAuthn ships as dependencies. Use HTTPS with the exact relying-party origin, or localhost for development.

## API

```ts
import { createPasskeys } from "@keel-kit/auth-passkey";
import { simpleWebAuthnLib } from "@keel-kit/auth-passkey/server";
import { passkeyRoutes } from "@keel-kit/auth-passkey/hono";
import { systemClock, systemRandom } from "@keel-kit/base";

const keys = createPasskeys(auth, store, {
  rpId: "example.org", rpName: "Example", origins: ["https://example.org"],
  clock: systemClock(), random: systemRandom, webauthn: simpleWebAuthnLib,
});
app.route("/keys", passkeyRoutes(keys, { auth }));
```

Mount behind http-guard with a trusted rate key. In the browser import `passkeySupported`, `enrollPasskey` and `loginWithPasskey` from `./browser`. Call `enrollPasskey({ baseUrl: "/keys", fetch }, label)` from an authenticated page or `loginWithPasskey({ baseUrl: "/keys", fetch })` to start a new cookie session. Both return Results. Session tokens stay in the cookie. List credentials with GET /credentials and revoke with POST /revoke and a JSON object containing the passkey ID. Paths and schemas are in `./contract`.

For other transports, pass a freshly authenticated session to both registration methods and to revoke. Authorize the account before calling list. Login uses startLogin and finishLogin with a server-derived rate key, carrier and optional audience. Verification is required by default. Set userVerification to preferred only if the application accepts presence without verification.

## Seams

Use `pgPasskeyStore(db)` and `passkeyPgMigrations()` from `./pg`, or `sqlitePasskeyStore(db)` and `passkeySqliteMigrations` from `./stores/sqlite`. Append the migrations after auth's in the same schema. Credential IDs are unique. A duplicate insert returns the empty string. Counter updates in the supplied stores reject stale nonzero values. Keep account IDs stable, opaque and within the WebAuthn user handle limit of 64 UTF-8 bytes.

The default challenge store holds up to 256 entries per ceremony for two minutes. Login defaults to ten attempts per minute per rate key with successful attempts refunded. Inject shared `challenges` and `limiter` for multiple workers. Serialize credential changes per account across workers and reconcile the auth passkey count after interrupted writes across stores. Only a passkey session or explicit auth recovery can manage additional credentials.

## Testing

Import the three describe functions from `./testing` for passkey storage, challenge storage and WebAuthn. Memory implementations live in `./testing/passkey-store` and `./testing/challenge-store`. The fake from `./testing/webauthn` accepts its generated challenge as clientDataJSON for deterministic tests. It performs no cryptography. The database test uses pg-test and a disposable Postgres database.

## Lessons

Consume each challenge before verification, bind registration to the initiating session and keep login floods separate from registration. The auth package retires password sessions on validation when configured to refuse passwords and recovery is off. Removing the last credential enables fresh password login.
