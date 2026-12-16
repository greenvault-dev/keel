# @keel-kit/auth-pairing

## Purpose

Pair a headless client by comparing codes. The server persists a digest and hands a bearer token to one open channel after recording the device. Auth owns that session and its revocation.

## Install

Install `@keel-kit/auth-pairing` with its peers. Use Node with Web Crypto. For persistent stores add pg-kit or sqlite-kit and run the migrations below. The example uses contract-kit and test doubles.

## API

Run this as an ES module in a consumer with the peers installed. In an app, run the code generator on the device and submit the comparison from a freshly authenticated approval screen.

```js
import { createAuth, sessionCookieSpec } from "@keel-kit/auth";
import { memoryAuthStores } from "@keel-kit/auth/testing/auth-stores";
import { fakeAuthCrypto } from "@keel-kit/auth/testing/auth-crypto";
import { createPairing } from "@keel-kit/auth-pairing";
import { newPairingCode, hashPairingCode } from "@keel-kit/auth-pairing/device";
import { memoryPairingStores } from "@keel-kit/auth-pairing/testing/pairing-stores";
import { fakeChannel } from "@keel-kit/auth-pairing/testing/pairing-channel";
import { memoryRateLimiter, systemClock, systemRandom } from "@keel-kit/base";

const clock = systemClock(), random = systemRandom;
const limiter = memoryRateLimiter({ clock, maxKeys: 100, whenFull: "deny" });
const policy = { idleTtlMs: null, absoluteTtlMs: 600000, touchThrottleMs: 0 };
const auth = createAuth({
  clock, random, limiter, roles: ["member"], stores: memoryAuthStores(), crypto: fakeAuthCrypto(),
  credentialPolicy: { passwordAfterPasskey: "allow", recovery: false },
  http: { cookie: sessionCookieSpec({ baseName: "demo", scope: { kind: "host" } }) },
  sessions: { default: policy, byMethod: { device: policy } },
});
const account = await auth.accounts.create({ identifier: "demo", role: "member" });
if (!account.ok) throw new Error(account.error.kind);
const { session } = await auth.mintSession(account.value.accountId, { method: "password", carrier: "cookie" });
const pairing = createPairing(auth, { stores: memoryPairingStores(), clock, random, limiter });
const channel = fakeChannel(), code = newPairingCode(random);
const parked = await pairing.request({
  deviceId: "terminal", label: "Terminal", rateKey: "local", channel, codeHash: await hashPairingCode(code),
});
if (!parked.ok) throw new Error(parked.error.kind);
const approved = await pairing.approve(session, parked.value.requestId, code, "Terminal");
if (!approved.ok) throw new Error(approved.error.kind);
console.log((await auth.validate(channel.token, { touch: false })).ok);
pairing.close();
```

## Seams

Use `pgPairingStores` and `pairingPgMigrations()` from `./pg`, or `sqlitePairingStores` and `pairingSqliteMigrations` from `./stores/sqlite`. Append after auth and any passkey migrations. Keep one channel owner per device and route approvals and declines to it. Supply the trusted rate key, restrict approval and device administration to authorized sessions, and call `dropChannel` on disconnect. Register `sweep()` with lifecycle. The defaults allow ten requests per key per minute, 100 parked channels, five attempts, five minutes and 80 characters per label or name.

## Testing

Run `describePairingStoresConformance` and `describePairingChannelConformance` from `./testing`. The test crypto in the example is unsuitable for persistence. Use auth's production crypto in a real app.

## Lessons

A restart keeps sessions and request metadata. A missing channel requires a fresh request. A failed handoff revokes the new session and can leave the replaced device revoked. A revoked device remains bound to its account. For `ensureConfigured`, supply a Secret containing an unprefixed 32-byte base64url token. Rotate it after revocation. Serialize configuration changes per device.
