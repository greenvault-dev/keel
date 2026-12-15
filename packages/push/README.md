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
pnpm add web-push @keel-kit/file-store @keel-kit/lifecycle   # for ./server
pnpm add -D @keel-kit/contract-kit           # for ./testing
pnpm add -D @keel-kit/file-store             # for ./testing/key-file
```

`web-push`, `@keel-kit/file-store`, `@keel-kit/lifecycle` and `@keel-kit/contract-kit` are optional peers: only
`./server` imports the first three (lifecycle for the `Component` type alone), only `./testing` the fourth, and `./testing/key-file` file-store as well. Pin exact versions in applications. Available once keel's packages are
published. Node 22.18 or newer for `./server`.

| Entry | Platform | What |
|---|---|---|
| `@keel-kit/push` | neutral | PushPayload, its schema and payloadProblem, parseSubscription, SubscriptionFailures, the presence-report schema, Presence, pushEnv, the KeyFileSeam and KeyPair types |
| `@keel-kit/push/server` | node | resolveVapid, vapidComponent, webPushTransport, the send seams, vetSend and SendFailures, createNotifier, memoryPresence, createDigest |
| `@keel-kit/push/durable` | neutral | PushJob, PushJobStore, DurableFailures, DELIVER_OUTCOMES, createDurableDelivery |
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
function payloadProblem(p: PushPayload): string | undefined;   // why the schema would refuse it, every action counted as known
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
function vapidComponent(source: VapidSource, name = "push"): Component;   // lifecycle's Component, never gating
const URGENCIES = ["very-low", "low", "normal", "high"] as const;
const SendFailures: Failures<{ rejected: { status: number; retryable: boolean; retryAfterMs?: number }; timeout: {};
  network: { code?: string }; certificate: { code: string } }>;
type SendResult = Result<"sent" | "gone", SendFailure>;
interface SendOptions { ttlS?: number; urgency?: Urgency; topic?: string }
interface PushTransport { send(to: PushSubscriptionInput, p: PushPayload, o?: SendOptions): Promise<SendResult> }
function checkSendOptions(o?: SendOptions): void;   // a malformed option throws InvariantError
function isRetryable(e: SendFailure): boolean;   // timeout, network and 408, 429, 5xx; never certificate
function vetSend(to, p, o, vetting: ParseSubscriptionOptions, logger?):
  { ok: true; to: PushSubscriptionInput } | { ok: false; result: SendResult };
interface WebPushLib { sendNotification(sub, payload: string, options: { ...; signal: AbortSignal }): Promise<WebPushAnswer> }
interface WebPushAnswer { statusCode: number; retryAfter?: string }
function webPushLib(): WebPushLib;   // web-push's encryption; answers on the status line, one connection per send
function webPushTransport(v: Vapid, o?: { timeoutMs?; lib?: WebPushLib; clock?: Clock; extraHostSuffixes?;
  allowLocal?; logger? }): PushTransport;
interface SubscriptionStore { upsert(owner, deviceId, s); remove(owner, deviceId); list(owner); noteResult(owner, deviceId, r: SendResult, at) }
function memoryPresence(o: { clock: Pick<Clock, "now">; windowMs?: number; maxTabsPerOwner?: number }): Presence;
const DEFAULT_PRESENCE_TIMEOUT_MS = 2_000;  const DEFAULT_STORE_TIMEOUT_MS = 5_000;
function createNotifier(o: { transport; store; presence?; presenceTimeoutMs?; storeTimeoutMs?; clock?: Clock;
  logger? }): Notifier;
interface Notifier { send(owner, p, o?: SendOptions & { evenIfVisible?: boolean }): Promise<NotifyOutcome> }
interface NotifyOutcome { devices: number; delivered: number; gone: number; failed: number; retryable: number;
  skipped: boolean; storeFailed: boolean; retryAfterMs?: number }
function createDigest<M>(o: { windowMs; clock; dedupeKey(m); groupKey(m); render(g); deliver(p, group: DigestGroup<M>); logger? }):
  { add(m: M): void; flush(): Promise<void> };
interface DigestGroup<M> { key: string | undefined; messages: readonly M[] }

// @keel-kit/push/durable
interface PushJob { id: string; owner: string; payload: PushPayload; send?: SendOptions; createdAt: number; attempt: number }
interface PushJobStore { claim(id, leaseS): Promise<PushJob | "unknown" | null>; sent(id, attempt): Promise<boolean>;
  failed(id, attempt, nextAt: number | null): Promise<boolean> }   // false: a later claim holds the job, nothing changed
const DROP_REASONS = ["max_age", "max_attempts", "refused"] as const;
const DurableFailures: Failures<{ retry: { nextAt: number }; dropped: { reason: DropReason }; unknown_job: {} }>;
function createDurableDelivery(o: { jobs; notifier; clock; random; backoff?; leaseS?; maxAgeMs?; logger? }):
  { deliver(id: string): Promise<Result<DeliverOutcome, DurableFailure>> };
const DELIVER_OUTCOMES = ["sent", "no_devices", "skipped", "duplicate"] as const;
```

The sender checks every action title and serializes the original payload. The worker requires string action ids and titles, drops unknown ids, and strips extra fields from the parsed result.

### Subscriptions

`parseSubscription` takes what the browser posts, `PushSubscription.toJSON()` or the flat form, and returns the
flat form with the endpoint normalised. The endpoint must be https on port 443 with its host equal to, or under,
a known suffix; IP literals in every form, userinfo, a fragment, a trailing dot, whitespace and anything over
2048 characters are refused. The parser checks the encoding shape of p256dh (65 bytes, leading 0x04) and requires 16 bytes for auth. Both accept base64url with `=` padding. Key text longer than its padded size is refused before decoding. `allowLocal` admits a loopback host on any port, over https only (web-push cannot send over plain
http), for a local push service in development. Node checks that service's certificate like any other: for a
self-signed one, start the server with `NODE_EXTRA_CA_CERTS` pointing at the certificate's PEM file (issued for
`localhost`), rather than turning certificate checks off.

The store is keyed by owner and device. To unregister by endpoint (the browser knows only its endpoint), list
the owner's devices and remove the matching one.

### Keys

```ts
import { exitWithProblems, loadOrExit } from "@keel-kit/env/node";
import { pushEnv, vapidSettings } from "@keel-kit/push";
import { resolveVapid } from "@keel-kit/push/server";

const env = appEnv.merge(pushEnv("APP_")); // APP_VAPID_SUBJECT, _KEY_FILE, _PUBLIC_KEY, _PRIVATE_KEY
const { values } = loadOrExit(env, { logger });
const settings = vapidSettings(values, "APP_"); // an env_invalid failure, as a load gives
// The same report, log line and exit code loadOrExit gives a failed load.
if (!settings.ok) exitWithProblems(settings.error.problems, { logger });
const { vapid, source } =
  settings.value === undefined ? { source: "disabled" } : resolveVapid({ ...settings.value, logger });
```

The order is: configured keys, the key file, a generated pair written to the key file 0600 (atomically, never
widening an existing file), a generated pair kept in memory when the file cannot be written (`ephemeral`: every
restart then invalidates every subscription; it is logged as a warning, and `vapidComponent(source)` reports it
as a failed, non-gating lifecycle component, so `/health` shows the server degraded), and `disabled` (a warning) when neither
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
that fails validation with every action counted as known is `rejected` 400 (`payloadProblem` names why: `renotify` without
a tag, a url that is not a same-origin path such as `//host/x`, an empty kind, tag or action title), and one
over `PUSH_PAYLOAD_MAX_BYTES` is `rejected` 413. Both refusals are permanent, so durable delivery drops the job.
Nothing is sent in any of these cases. The `PushPayload` type cannot express those rules, so check a payload
with `payloadProblem` where it is built or enqueued. A malformed extra suffix
throws when the transport is built. 2xx is sent; 404 and 410 gone; 408, 429 and 5xx retryable; any other
status permanent. A retryable refusal carries the push service's `Retry-After` as `retryAfterMs` (whole seconds
or an HTTP date, read on the injected clock; a malformed header is ignored). No answer within `timeoutMs`
(default 15 s, on the injected clock) is `timeout`, and the request is then aborted, freeing its socket. A
certificate node refuses (self-signed, expired, issued for another host) is `certificate` with node's `code`,
such as `DEPTH_ZERO_SELF_SIGNED_CERT`, and is permanent: it stays refused until the server's trust or the
service's certificate changes. Any other socket error is `network`, retryable, with node's `code` when it has
one (`ECONNREFUSED`, `ENOTFOUND`, ...). `push.send_failed` logs the kind with the status, `retryAfterMs` or
`code`. The answer is the status line: a push service that accepts with 201 and is slow with its body has
accepted the push, and the body is not read. The default TTL is one day and the default urgency `normal`; a
topic is 1 to 32 base64url characters.

Narrowing `extraHostSuffixes` or turning `allowLocal` off removes the stored subscriptions that relied on them at
their next send.

`createNotifier` sends to every device of the owner in parallel and notes every outcome, a gone one before it
removes the subscription. `devices` counts the owner's subscriptions, split into `delivered`, `gone` and
`failed`; `retryable` counts the failed ones whose failure may pass later (timeout, socket failure, 408, 429,
5xx), and `retryAfterMs` is the longest `Retry-After` among them. `delivered: 0` means nobody received the
push, also when nothing failed (the owner had no device left). While the owner has a visible tab it sends
nothing and returns `skipped`, unless `evenIfVisible`. A Presence that fails, or does not answer within
`presenceTimeoutMs` (default 2 s, on the injected clock), fails open: the push is sent and
`push.presence_failed` is logged with the reason. Every SubscriptionStore call is bounded by `storeTimeoutMs`
(default 5 s): a `list` that fails or does not answer ends the send with `storeFailed: true` and nothing sent
(`push.store_failed`, with `op` and `reason`), and a `noteResult` or `remove` that does is logged
(`push.note_failed`, `push.remove_failed`) while the send goes on. `send` never rejects for a failing seam, so
a stalled shared Presence or store never holds a send, a digest flush or a durable job; check `storeFailed`
where a lost push matters. Logs carry the owner, the device and the push service's host; an endpoint path is
a capability and is never logged, nor is a payload. `memoryPresence` is single-process; several replicas need a
shared Presence that passes the same contract.

### Digest

iOS ignores tag collapse, so a burst of messages arrives as a stack. `createDigest` holds messages for
`windowMs` after the first (a later one does not move the window), keeps the latest per `dedupeKey` in its first
place, and renders one payload per `groupKey` (a message without one is sent alone). `deliver(p, group)`
receives the group's key and messages beside the payload, so routing data such as the owner can come from the
group instead of riding in `payload.data` to the device. Both keys run in `add`, so
one that throws reaches the caller and loses nothing queued. Groups are never merged, so the collapse tag must
carry every grouping dimension. A failed render (`push.digest_render_failed`) or delivery (`push.digest_deliver_failed`) is
logged with the group's key as `group` and its `size`, and loses no other group; keep the key free of message
text, since it is logged. `flush` also
waits for deliveries the window already started, so register it as a periodic safety net and as a shutdown
hook through lifecycle's `every` and its flush phase. A bug (InvariantError) rejects a manual flush and is
rethrown as uncaught from the window's own.

### Durable delivery

`createDurableDelivery(...).deliver(id)` claims the job for a lease (default 60 s), drops it when older than
`maxAgeMs` (default 24 h), sends through the notifier with the job's own options and a TTL capped by what is
left of `maxAgeMs`, and finishes it: `sent` when a device took it, `no_devices` when the owner had no
subscription left to take it (none, or every one gone), `skipped` when the owner was looking. When every
failure was permanent (a refusal such as 400, 403 or 413, or a refused certificate) it is `dropped: refused` at
once. Otherwise, also when the subscription store failed, it persists the next attempt at
`now + backoffDelay(policy, attempt)` (default 30 s doubling to 5 min, equal jitter), or later when a push
service's `Retry-After` asks for longer, and returns `retry`, or `dropped: max_attempts` once `maxAttempts`
deliveries (default 4, the first included) have failed. `sent` and
`failed` carry the claim's attempt, and a store ignores them once a later claim holds the job (and answers
false), so a worker whose lease ran out never revives or releases a job it lost; its `deliver` then returns
`duplicate`, not a `retry` that was never persisted. An id no job has is `unknown_job`, not `duplicate`. Keep the lease above one notifier send: the store and
presence lookups plus one transport deadline. Drive it from the app's job system: a
sweep on lifecycle's `every` over due ids, or a lease handler of the jobs package. No production job store
ships, and listing due ids is the app's own query, not part of the seam: a job is due when it is not finished,
its due time (its creation, then each `nextAt` that `failed` stored) has come, and no lease holds it.

### Persistence

No production SubscriptionStore or PushJobStore ships: the app owns its database. This Postgres sketch has the
behaviour the contracts ask for; times are epoch ms from the app's injected clock, passed as `$now`, never the
database's `now()`, so the contract's fake clock drives it too. Run the contracts under `./testing` against
the result.

```sql
create table push_subscriptions (
  owner text not null, device_id text not null,
  endpoint text not null, p256dh text not null, auth text not null,
  last_result text, last_at bigint,             -- noteResult: "sent", "gone" or the failure kind
  primary key (owner, device_id)
);
-- upsert:     insert ... values ($1, $2, $3, $4, $5) on conflict (owner, device_id) do update
--               set endpoint = excluded.endpoint, p256dh = excluded.p256dh, auth = excluded.auth;
-- list:       select device_id, endpoint, p256dh, auth from push_subscriptions where owner = $1;
-- noteResult: update push_subscriptions set last_result = $3, last_at = $4 where owner = $1 and device_id = $2;
-- remove:     delete from push_subscriptions where owner = $1 and device_id = $2;

create table push_jobs (
  id text primary key, owner text not null, payload jsonb not null, send jsonb,
  created_at bigint not null,
  due_at bigint not null,                       -- created_at, then each nextAt
  attempt integer not null default 0,
  lease_until bigint,
  finished boolean not null default false
);
create index push_jobs_due on push_jobs (due_at) where not finished;

-- claim($id, $leaseS, $now): one statement, so of concurrent claims exactly one updates the row. No row
-- returned: "unknown" when `select 1 from push_jobs where id = $id` finds nothing, otherwise null.
update push_jobs set attempt = attempt + 1, lease_until = $now + $leaseS * 1000
  where id = $id and not finished and due_at <= $now and (lease_until is null or lease_until <= $now)
  returning id, owner, payload, send, created_at, attempt;
-- sent($id, $attempt): true when one row changed.
update push_jobs set finished = true, lease_until = null where id = $id and attempt = $attempt;
-- failed($id, $attempt, $nextAt::bigint): true when one row changed.
update push_jobs set lease_until = null, finished = ($nextAt is null), due_at = coalesce($nextAt, due_at)
  where id = $id and attempt = $attempt and not finished;
-- due ids, for the sweep:
select id from push_jobs where not finished and due_at <= $now and (lease_until is null or lease_until <= $now)
  order by due_at limit $batch;
```

## Seams

- **SubscriptionStore** (`subscription-store`), **Presence** (`presence`), **PushTransport** (`push-transport`),
  **PushJobStore** (`push-job-store`) and **KeyFileSeam** (`key-file`, synchronous), each with its contract and
  fake under `./testing`. A job store must give a job to exactly one of any number of concurrent claims, answer
  "unknown" for an id it does not hold, and ignore (answering false) the sent and failed of a claim a later one
  replaced. `KeyFileSeam` and `KeyPair` are also exported as types from the neutral root, so an app's own fake
  needs no `./server` import.
- **WebPushLib**, keel's own structural type of web-push's `sendNotification`, with `fakeWebPushLib` under
  `./testing/web-push-lib`. It has no contract of its own: the push-transport contract runs through
  webPushTransport over it.
- `generate` for the key pair.
- Clock and Random come from base; the app renders payloads and owns the copy.

## Testing

`test/push.contract.test.ts` runs the five contracts against the fakes, the push-transport contract also
against `webPushTransport` over a fake WebPushLib, and the key-file contract also against `nodeKeyFile` in a
scratch folder. The push-transport contract scripts 201, 202, 404, 410, 408, 429, 5xx, 4xx, socket failure and
timeout answers, a refused certificate (permanent, with its code), Retry-After on a retryable answer, refused
endpoints and malformed keys (gone), payloads that fail payloadProblem (400),
payloads at the size cap, one byte over and over only in UTF-8 bytes, and malformed options. Its fixture subscription carries a real P-256 point, so a transport
that encrypts before its HTTP layer passes it too. Unit tests cover the
parseSubscription refusal table (IP literals in decimal, hex, octal and IPv6, look-alike suffixes, userinfo,
ports, http), the payload schema (empty action titles; actions outside the id list are dropped, not refused, so a worker built
before a new action still shows the notification; url forms) and payloadProblem, resolveVapid's fallback
order with one real-disk case for the 0600 mode, the env fragment's partial and malformed configurations, the
notifier (a stalled Presence times out and sends; a stalled or failing store ends the send with
`storeFailed`), the digest (failure logs name the group), Retry-After parsing and certificate codes, webPushLib's request answering on the status line
of a 201 whose body never ends, and durable delivery's single winner, backoff schedule, permanent refusals, partial
success, `no_devices`, Retry-After as a floor, a failing store, the TTL cap, stale claims, max age and max
attempts. Clocks are fake throughout.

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
  deadline on the injected clock, and the deadline aborts the send's own connection so the request does not live on.
- web-push's sendNotification waits for the whole response body; a service that accepted with 201 and drips its
  body would read as a timeout and be sent again. Answer on the status line.
- Every await on a shared store needs a bound: a Presence or a SubscriptionStore that never answers would hold
  the send and every shutdown hook waiting on it.
- A refused certificate is not a flaky network: retrying it only delays the drop, so it is its own kind with
  node's code, and permanent.
- A push service's `Retry-After` is a floor for the next attempt; the backoff alone may come back sooner.
- A push nobody received is not `sent`: an owner without devices finishes as `no_devices`.
- A refusal is only worth retrying when it can pass later: durable delivery retries timeouts, socket failures,
  408, 429 and 5xx, and drops a push every device refused for good.
- A claim lease can run out under a slow send; ending a job must name the claim, or a stale worker revives it.
- Strip base64 padding with a scan: `/=+$/` backtracks quadratically on a long run of `=` that does not end the
  text.
- web-push sends over https only, so a local push service must speak https too.
- web-push 4 is ESM with named exports only and ships no types; keel types the part it uses itself.
- A browser refuses to show a notification with `renotify` and no `tag`, so the schema refuses it, and the
  server refuses to send it: a push the worker cannot show must not count as delivered.
- One Web Push record holds 4096 bytes; aes128gcm takes 103 of them, leaving 3993 bytes of JSON.
- The persisted VAPID key must survive restarts: a new key invalidates every subscription.
