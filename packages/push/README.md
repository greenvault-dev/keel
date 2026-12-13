# @keel-kit/push

## Purpose

The Web Push contract and its server side. The neutral root holds the payload and its schema, subscription
parsing limited to known push services, the presence-report wire shape, the Presence type and the env
fragment. `./server` resolves VAPID keys, sends through web-push, classifies the answers, suppresses pushes
to an owner with a visible tab and runs the digest. `./durable` holds the delivery step of a persisted push
job, which the app's job system schedules.

## Install

```sh
pnpm add @keel-kit/push @keel-kit/base @keel-kit/result @keel-kit/env @keel-kit/log @keel-kit/http-guard zod
pnpm add web-push @keel-kit/file-store       # for ./server
pnpm add -D @keel-kit/contract-kit           # for ./testing
pnpm add -D @keel-kit/file-store             # for ./testing/key-file
```

`web-push`, `@keel-kit/file-store` and `@keel-kit/contract-kit` are optional peers: only `./server` imports the
first two, only `./testing` the third, and `./testing/key-file` file-store as well. Pin exact versions in applications. Available once keel's packages are
published. Node 22.18 or newer for `./server`.

| Entry | Platform | What |
|---|---|---|
| `@keel-kit/push` | neutral | PushPayload and its schema, parseSubscription, SubscriptionFailures, the presence-report schema, Presence, pushEnv |
| `@keel-kit/push/server` | node | resolveVapid, webPushTransport, the send seams, vetSend and SendFailures, createNotifier, memoryPresence, createDigest |
| `@keel-kit/push/durable` | neutral | PushJob, PushJobStore, DurableFailures, createDurableDelivery |
| `@keel-kit/push/testing` | neutral | the contracts of the five seams, their describe functions, example fixtures |
| `@keel-kit/push/testing/subscription-store` | neutral | memorySubscriptionStore |
| `@keel-kit/push/testing/presence` | neutral | memoryPresence |
| `@keel-kit/push/testing/push-transport` | neutral | fakePushTransport |
| `@keel-kit/push/testing/push-job-store` | neutral | memoryPushJobStore |
| `@keel-kit/push/testing/key-file` | node | memoryKeyFile |
| `@keel-kit/push/testing/web-push-lib` | neutral | fakeWebPushLib |

The root is safe in a browser and a service worker: the worker parses payloads with `pushPayloadSchema`.

## API

```ts
// @keel-kit/push
interface PushPayload<A extends string = string> { kind: string; title: string; body: string; url: `/${string}`;
  tag?: string; renotify?: boolean; actions?: readonly { action: A; title: string }[]; data?: Record<string, string> }
function pushPayloadSchema<const A extends string>(actionIds: readonly A[]): z.ZodType<PushPayload<A>>;
const PUSH_PAYLOAD_MAX_BYTES = 3993;                      // UTF-8 JSON bytes that fit one Web Push record
interface PushSubscriptionInput { endpoint: string; p256dh: string; auth: string }
const SubscriptionFailures: Failures<{ invalid_subscription; invalid_endpoint; unknown_push_service; invalid_keys }>;
const DEFAULT_PUSH_SERVICE_SUFFIXES: readonly string[];   // FCM, Mozilla autopush, Apple, WNS
const MAX_ENDPOINT_LENGTH = 2048;
interface ParseSubscriptionOptions { extraHostSuffixes?: readonly string[]; allowLocal?: boolean }
function parseSubscription(v: unknown, o?: ParseSubscriptionOptions): Result<PushSubscriptionInput, SubscriptionFailure>;
function checkHostSuffixes(extra: readonly string[]): string[];   // normalised; a malformed one throws
const presenceReportSchema: z.ZodType<{ tab: string; visible: boolean }>;
interface Presence { report(owner, tab, visible): Promise<void>; visible(owner): Promise<boolean> }
function pushEnv(prefix: string): EnvContract<PushEnvShape>;
function vapidSettings(values: PushEnvValues, prefix: string): Result<VapidSettings | undefined, EnvFailure>;
interface VapidSettings { subject: string; keyFile?: string; configured?: { publicKey: string; privateKey: Secret } }
function isVapidPublicKey(text: string): boolean;  function isVapidPrivateKey(text: string): boolean;
function isVapidSubject(text: string): boolean;

// @keel-kit/push/server
const VAPID_SOURCES = ["config", "store", "generated", "ephemeral", "disabled"] as const;
interface KeyPair { publicKey: string; privateKey: string }
interface Vapid { publicKey: string; privateKey: Secret; subject: string }
interface KeyFileSeam<W extends FailureBase = FailureBase> { read(path): Result<string, ReadFailure>;
  create(path, text): Result<"created" | "exists", W>; write(path, text): Result<void, W> }
function nodeKeyFile(): KeyFileSeam<FileFailure>;
function resolveVapid(o: VapidSettings & { fs?: KeyFileSeam<FileFailure>; generate?: () => KeyPair; logger?: Logger }):
  { vapid?: Vapid; source: VapidSource };
const URGENCIES = ["very-low", "low", "normal", "high"] as const;
const SendFailures: Failures<{ rejected: { status: number; retryable: boolean }; timeout: {}; network: {} }>;
type SendResult = Result<"sent" | "gone", SendFailure>;
interface SendOptions { ttlS?: number; urgency?: Urgency; topic?: string }
interface PushTransport { send(to: PushSubscriptionInput, p: PushPayload, o?: SendOptions): Promise<SendResult> }
function checkSendOptions(o?: SendOptions): void;   // a malformed option throws InvariantError
function isRetryable(e: SendFailure): boolean;
function vetSend(to, p, o, vetting: ParseSubscriptionOptions, logger?):
  { ok: true; to: PushSubscriptionInput } | { ok: false; result: SendResult };
interface WebPushLib { sendNotification(sub, payload: string, options: { ...; signal: AbortSignal }): Promise<{ statusCode: number }> }
function webPushLib(): WebPushLib;   // web-push, one https.Agent per send, destroyed on abort
function webPushTransport(v: Vapid, o?: { timeoutMs?; lib?: WebPushLib; clock?: Clock; extraHostSuffixes?;
  allowLocal?; logger? }): PushTransport;
interface SubscriptionStore { upsert(owner, deviceId, s); remove(owner, deviceId); list(owner); noteResult(owner, deviceId, r: SendResult, at) }
function memoryPresence(o: { clock: Pick<Clock, "now">; windowMs?: number; maxTabsPerOwner?: number }): Presence;
function createNotifier(o: { transport; store; presence?; clock?; logger? }): Notifier;
interface Notifier { send(owner, p, o?: SendOptions & { evenIfVisible?: boolean }):
  Promise<{ delivered: number; gone: number; failed: number; retryable: number; skipped: boolean }> }
function createDigest<M>(o: { windowMs; clock; dedupeKey(m); groupKey(m); render(g); deliver(p); logger? }):
  { add(m: M): void; flush(): Promise<void> };

// @keel-kit/push/durable
interface PushJob { id: string; owner: string; payload: PushPayload; send?: SendOptions; createdAt: number; attempt: number }
interface PushJobStore { claim(id, leaseS): Promise<PushJob | null>; sent(id, attempt): Promise<void>;
  failed(id, attempt, nextAt: number | null): Promise<void> }
const DROP_REASONS = ["max_age", "max_attempts", "refused"] as const;
const DurableFailures: Failures<{ retry: { nextAt: number }; dropped: { reason: DropReason } }>;
function createDurableDelivery(o: { jobs; notifier; clock; random; backoff?; leaseS?; maxAgeMs?; logger? }):
  { deliver(id: string): Promise<Result<"sent" | "skipped" | "duplicate", DurableFailure>> };
```

### Subscriptions

`parseSubscription` takes what the browser posts, `PushSubscription.toJSON()` or the flat form, and returns the
flat form with the endpoint normalised. The endpoint must be https on port 443 with its host equal to, or under,
a known suffix; IP literals in every form, userinfo, a fragment, a trailing dot, whitespace and anything over
2048 characters are refused. p256dh must be an uncompressed P-256 point (65 bytes, leading 0x04) and auth 16
bytes, base64url with `=` padding tolerated; key text longer than its padded size is refused before it is
decoded. `allowLocal` admits a loopback host on any port, over https only (web-push cannot send over plain
http), for a local push service in development.

The store is keyed by owner and device. To unregister by endpoint (the browser knows only its endpoint), list
the owner's devices and remove the matching one.

### Keys

```ts
import { pushEnv, vapidSettings } from "@keel-kit/push";
import { resolveVapid } from "@keel-kit/push/server";

const env = appEnv.merge(pushEnv("APP_")); // APP_VAPID_SUBJECT, _KEY_FILE, _PUBLIC_KEY, _PRIVATE_KEY
const { values } = loadOrExit(env, { logger });
const settings = vapidSettings(values, "APP_"); // an env_invalid failure, as a load gives
if (!settings.ok) exitWith(formatProblems(settings.error.problems));
const { vapid, source } =
  settings.value === undefined ? { source: "disabled" } : resolveVapid({ ...settings.value, logger });
```

The order is: configured keys, the key file, a generated pair written to the key file 0600 (atomically, never
widening an existing file), a generated pair kept in memory when the file cannot be written (`ephemeral`: every
restart then invalidates every subscription, so report it as degraded), and `disabled` (a warning) when neither
is given. A half-set key pair, a key file without a subject, or a malformed key or subject fails the env load;
keys without a subject, or a subject with neither keys nor a key file, make `vapidSettings` fail the same way
(`env_invalid`, a `missing` problem under the prefix). A bad subject, a malformed key, or a configured public
key that is not the private key's, passed straight to resolveVapid, throws. Push never turns itself off
silently. A corrupt key file, or one whose keys do not match, is replaced (logged); a file that exists but
cannot be read is left alone. A missing file is created exclusively, so of several processes booting on one
volume the first one's pair stands and the others read it back.

### Sending

Both transports run `vetSend` first: a malformed option (ttlS, urgency, topic) is a bug and throws; the
subscription checks run again with the transport's own `extraHostSuffixes` and `allowLocal`, and a stored row
that fails them is `gone` (it can never take a push from this server, so the notifier removes it); a payload
over `PUSH_PAYLOAD_MAX_BYTES` is `rejected` 413. Nothing is sent in either case. A malformed extra suffix
throws when the transport is built. 2xx is sent; 404 and 410 gone; 408, 429 and 5xx retryable; any other
status permanent; no answer within `timeoutMs` (default 15 s, on the injected clock) is `timeout`, and the
request is then aborted, freeing its socket; a socket error is `network`. The default TTL is one day and the
default urgency `normal`; a topic is 1 to 32 base64url characters.

Narrowing `extraHostSuffixes` or turning `allowLocal` off removes the stored subscriptions that relied on them at
their next send.

`createNotifier` sends to every device of the owner in parallel and notes every outcome, a gone one before it
removes the subscription. `failed` counts the failed devices and `retryable` those whose failure may pass later
(timeout, socket failure, 408, 429, 5xx). While the owner has a visible tab it sends nothing and returns `skipped`, unless `evenIfVisible`. A
failing Presence fails open. Logs carry the owner, the device and the push service's host; an endpoint path is
a capability and is never logged, nor is a payload. `memoryPresence` is single-process; several replicas need a
shared Presence that passes the same contract.

### Digest

iOS ignores tag collapse, so a burst of messages arrives as a stack. `createDigest` holds messages for
`windowMs` after the first (a later one does not move the window), keeps the latest per `dedupeKey` in its first
place, and renders one payload per `groupKey` (a message without one is sent alone). Both keys run in `add`, so
one that throws reaches the caller and loses nothing queued. Groups are never merged, so the collapse tag must
carry every grouping dimension. A failed render or delivery is logged and loses no other group. `flush` also
waits for deliveries the window already started, so register it as a periodic safety net and as a shutdown
hook through lifecycle's `every` and its flush phase. A bug (InvariantError) rejects a manual flush and is
rethrown as uncaught from the window's own.

### Durable delivery

`createDurableDelivery(...).deliver(id)` claims the job for a lease (default 60 s), drops it when older than
`maxAgeMs` (default 24 h), sends through the notifier with the job's own options and a TTL capped by what is
left of `maxAgeMs`, and finishes it when a device took it, no device failed, or the owner was looking. When
every failure was a permanent refusal it is `dropped: refused` at once. Otherwise it persists the next attempt
at `now + backoffDelay(policy, attempt)` (default 30 s doubling to 5 min, equal jitter) and returns `retry`, or
`dropped: max_attempts` once `maxAttempts` deliveries (default 4, the first included) have failed. `sent` and
`failed` carry the claim's attempt, and a store ignores them once a later claim holds the job, so a worker whose
lease ran out never revives or releases a job it lost. Keep the lease above one notifier send: the store and
presence lookups plus one transport deadline. Drive it from the app's job system: a
sweep on lifecycle's `every` over due ids, or a lease handler of the jobs package.

## Seams

- **SubscriptionStore** (`subscription-store`), **Presence** (`presence`), **PushTransport** (`push-transport`),
  **PushJobStore** (`push-job-store`) and **KeyFileSeam** (`key-file`, synchronous), each with its contract and
  fake under `./testing`. A job store must give a job to exactly one of any number of concurrent claims, and
  ignore the sent and failed of a claim a later one replaced.
- **WebPushLib**, keel's own structural type of web-push's `sendNotification`, with `fakeWebPushLib` under
  `./testing/web-push-lib`. It has no contract of its own: the push-transport contract runs through
  webPushTransport over it.
- `generate` for the key pair.
- Clock and Random come from base; the app renders payloads and owns the copy.

## Testing

`test/push.contract.test.ts` runs the five contracts against the fakes, the push-transport contract also
against `webPushTransport` over a fake WebPushLib, and the key-file contract also against `nodeKeyFile` in a
scratch folder. The push-transport contract scripts 201, 202, 404, 410, 408, 429, 5xx, 4xx, socket failure and
timeout answers, refused endpoints and malformed keys (gone), payloads at the size cap, one byte over and over
only in UTF-8 bytes, and malformed options. Its fixture subscription carries a real P-256 point, so a transport
that encrypts before its HTTP layer passes it too. Unit tests cover the
parseSubscription refusal table (IP literals in decimal, hex, octal and IPv6, look-alike suffixes, userinfo,
ports, http), the payload schema (empty action titles, unknown actions, url forms), resolveVapid's fallback
order with one real-disk case for the 0600 mode, the env fragment's partial and malformed configurations, the
notifier, the digest, and durable delivery's single winner, backoff schedule, permanent refusals, partial
success, the TTL cap, stale claims, max age and max attempts. Clocks are fake throughout.

To run your own implementation through a contract:

```ts
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { describePushJobStoreConformance } from "@keel-kit/push/testing";

describePushJobStoreConformance(async () => ({ jobs, add, now, advance }), vitestApi, { label: "sql" });
```

## Lessons

- A partial VAPID configuration must fail at boot; it never disables push silently.
- The endpoint path is the subscription's capability: log the host only.
- Vet the endpoint host against the push services' suffixes after URL parsing: the parser normalises every IPv4
  form and drops tabs and line breaks, so the raw text is checked for whitespace first. Check again before each
  send, because stored rows outlive the rules they were written under.
- web-push's `timeout` is a socket idle timeout; a slow drip never trips it, so the send also runs under a
  deadline on the injected clock, and the deadline destroys the send's own agent so the request does not live on.
- A refusal is only worth retrying when it can pass later: durable delivery retries timeouts, socket failures,
  408, 429 and 5xx, and drops a push every device refused for good.
- A claim lease can run out under a slow send; ending a job must name the claim, or a stale worker revives it.
- Strip base64 padding with a scan: `/=+$/` backtracks quadratically on a long run of `=` that does not end the
  text.
- web-push sends over https only, so a local push service must speak https too.
- web-push 4 is ESM with named exports only and ships no types; keel types the part it uses itself.
- A browser refuses to show a notification with `renotify` and no `tag`, so the schema refuses it.
- One Web Push record holds 4096 bytes; aes128gcm takes 103 of them, leaving 3993 bytes of JSON.
- The persisted VAPID key must survive restarts: a new key invalidates every subscription.
