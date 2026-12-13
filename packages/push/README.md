# @keel-kit/push

## Purpose

The Web Push contract and its server side. The neutral root holds the payload and its schema, subscription parsing limited to known push services, and the presence-report wire shape. `./server` resolves VAPID keys, sends, classifies the results, suppresses pushes to a visible tab and runs the digest. `./durable` holds the delivery steps the app's job system schedules.

## Install

```sh
pnpm add @keel-kit/push
```

Peers: `@keel-kit/base`, `@keel-kit/result`, `@keel-kit/env`, `@keel-kit/log`, `@keel-kit/http-guard` and `zod`; `web-push` and `@keel-kit/file-store` for `./server` only; `@keel-kit/contract-kit` for `./testing` only.

Pin exact versions in applications. Available once keel's packages are published.

## API

| Entry | Platform | What it holds |
|---|---|---|
| `@keel-kit/push` | neutral | PushPayload and its schema, parseSubscription, SubscriptionFailures, the presence-report schema, the Presence type |
| `@keel-kit/push/server` | node | VAPID keys, the web-push transport, send classification, presence suppression, the digest |
| `@keel-kit/push/durable` | neutral | the delivery steps the app's job system schedules |
| `@keel-kit/push/testing` | neutral | the contracts of the four seams and their describe functions |
| `@keel-kit/push/testing/subscription-store` | neutral | memorySubscriptionStore |
| `@keel-kit/push/testing/presence` | neutral | memoryPresence |
| `@keel-kit/push/testing/push-transport` | neutral | fakePushTransport |
| `@keel-kit/push/testing/push-job-store` | neutral | memoryPushJobStore |

The full surface is in the package's section of the domain design document; it lands here as the package is built.

## Seams

- **SubscriptionStore** (`subscription-store`), **Presence** (`presence`), **PushTransport** (`push-transport`) and **PushJobStore** (`push-job-store`), each with its contract and fake under `./testing`.
- Clock and Random, the key-file seam and the app's payload rendering are passed in.

## Testing

Each seam's contract runs against its fake. Sends are tested with a scripted fake transport answering 201, 404, 410, 429 and 5xx; nothing reaches the network.

## Lessons

- A partial VAPID configuration must fail at boot; it never disables push silently.
