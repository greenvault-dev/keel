# @keel-kit/base

## Purpose

The injected primitives every keel package takes instead of reaching for globals: time, randomness, ids,
backoff and retry, per-key ordering, concurrency limits, rate limits, timeouts, the fetch and socket seams, a
pool of warm resources, machine paths, JSON equality and a streaming tar reader. base holds the system implementations and the only fakes of these seams; other test kits
re-export the fakes rather than defining their own. base logs nothing and takes no logger.

## Install

```sh
pnpm add @keel-kit/base @keel-kit/result zod
```

That line is everything base needs, at run time and for the fakes in `./testing/<seam>`. Only the seam
contracts in `@keel-kit/base/testing` need one more package: `pnpm add -D @keel-kit/contract-kit`. Pin exact
versions in applications. Available once keel's packages are published. Node 22.18 or newer.

| Entry | Platform | What |
|---|---|---|
| `@keel-kit/base` | neutral | the primitives and seam types |
| `@keel-kit/base/pool` | neutral | `ResourcePool` |
| `@keel-kit/base/paths` | node | `keelPaths`, `ignoredPathVariables`, `ownDir`, `keySegment`, `ensurePrivateDir`, `pathErrno` |
| `@keel-kit/base/tar` | neutral | `readTar`: a streaming tar reader that refuses hostile archives |
| `@keel-kit/base/testing` | neutral | the seam contracts and `describe<Seam>Conformance` |
| `@keel-kit/base/testing/<seam>` | neutral | the fakes: `clock`, `random`, `ids`, `fetch`, `web-socket`, `event-source`, and `rate-limiter` (the memory limiter on a fake clock) |
| `@keel-kit/base/testing/tar` | neutral | tar fixtures: `tarArchive`, `tar`, `paxMember`, `gnuLongName`, `tarStream` |

## API

```ts
type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
type JsonObject = { [k: string]: Json };
function jsonEqual(a: unknown, b: unknown): boolean;          // deep, key order ignored, undefined keys absent
function stableStringify(value: unknown, indent?: number): string | undefined;   // JSON.stringify, keys sorted
type Cancel = () => void;

interface Clock { now(): number /* epoch ms */; setTimeout(fn: () => void, ms: number): Cancel }
const systemClock: Clock & ((o?: { unref?: boolean }) => Clock);   // a Clock itself, or called for unref
function every(clock: Clock, ms: number, fn: () => void | Promise<void>,
  o?: { signal?: AbortSignal; immediate?: boolean; onError?: (e: unknown) => void }): Cancel;

interface Random { bytes(n: number): Uint8Array }
const systemRandom: Random;                                   // crypto.getRandomValues
function randomToken(random: Random, bytes?: number /* 32 */): string;   // base64url, no padding
function randomInt(random: Random, maxExclusive: number): number;        // uniform; maxExclusive 1 to 2^48
interface IdSource { next(): string }
const systemIds: IdSource;                                    // UUID v4 from systemRandom

interface BackoffPolicy { baseMs: number; maxMs: number; factor?: number /* 2 */;
  jitter: "full" | "equal" | "none"; maxAttempts?: number }
function backoffDelay(p: BackoffPolicy, attempt: number /* 1-based retry */, random: Random): number | null;
function checkBackoffPolicy(p: BackoffPolicy): void;          // throws InvariantError for a malformed policy
type RetryDecision = boolean | { delayMs: number };
function retry<T, E extends FailureBase>(call: (attempt: number) => Promise<Result<T, E>>,
  o: { policy: BackoffPolicy; clock: Clock; random: Random; signal?: AbortSignal;
       shouldRetry?(failure: E, attempt: number): RetryDecision }): Promise<Result<T, E | AbortedFailure>>;

interface KeyedLane { run<T>(key: string, fn: () => Promise<T>): Promise<T>; idle(key: string): Promise<void>; readonly size: number }
function createKeyedLane(): KeyedLane;

const LimiterFailures: Failures<{ busy: { queued: number }; aborted: {} }>;
interface Limiter { run<T>(fn: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<Result<T, LimiterFailure>>;
  readonly running: number; readonly queued: number }
function createLimiter(o: { concurrency: number; maxQueue?: number }): Limiter;

interface LimitRule { name: string; key: string; limit: number; windowMs: number }
const RateLimiterFailures: Failures<{ rate_limited: { rule: string; retryAfterMs: number } }>;
interface LimitTicket { id: string; rules: readonly LimitRule[] }
interface RateLimiter { take(rules: readonly LimitRule[]): Promise<Result<LimitTicket, RateLimiterFailure>>;
  refund(ticket: LimitTicket): Promise<void> }
const WHEN_FULL: readonly ["deny", "evict-oldest"];
function memoryRateLimiter(o: { maxKeys: number; whenFull: WhenFull; clock: Pick<Clock, "now"> }): RateLimiter;
function waitForSlot(limiter: RateLimiter, rules: readonly LimitRule[],
  o: { clock: Clock; signal?: AbortSignal; maxWaitMs?: number }): Promise<Result<LimitTicket, RateLimiterFailure | AbortedFailure>>;

const TimeoutFailures: Failures<{ timeout: { ms: number }; aborted: {} }>;
type AbortedFailure = Extract<TimeoutFailure, { kind: "aborted" }>;
function sleep(ms: number, o: { clock: Clock; signal?: AbortSignal }): Promise<Result<void, AbortedFailure>>;
function withTimeout<T>(p: Promise<T>, ms: number, o: { clock: Clock; signal?: AbortSignal }): Promise<Result<T, TimeoutFailure>>;

type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
const WS_STATE: { connecting: 0; open: 1; closing: 2; closed: 3 };
interface WebSocketLike { url; readyState; send(data); close(code?, reason?); add/removeEventListener("open" | "message" | "error" | "close", listener) }
type WebSocketFactory = (url: string, protocols?: string | readonly string[]) => WebSocketLike;
const systemWebSocket: WebSocketFactory;                      // the platform WebSocket; a failed connect ends alike on every Node
interface EventSourceLike { url; readyState /* 0 | 1 | 2 */; close(); add/removeEventListener(type, (e: { data; lastEventId }) => void) }
type EventSourceFactory = (url: string, init?: { withCredentials?: boolean }) => EventSourceLike;

function errorCode(thrown: unknown): string | undefined;      // the string `code` of a thrown value, e.g. "ENOENT"

function encodeBase64url(bytes: Uint8Array): string;          // no padding
function decodeBase64url(text: string): Uint8Array | undefined;   // undefined when it is not base64url
function escapeAttribute(text: string): string;               // &, ", ', < and > escaped for markup
function isPlainName(name: string, o?: { maxLength?: number /* 64 */ }): boolean;
function isSafeRelativePath(path: string): boolean;           // relative, '/' separated, cannot leave its folder
```

- **Time.** A consumer that only reads time takes `Pick<Clock, "now">`. `setTimeout` never calls back
  synchronously and never before its delay; a negative or NaN delay counts as 0, and `Infinity` never fires.
  `systemClock` waits out a delay longer than the platform timers allow (2^31 - 1 ms) in steps, so it fires on
  time instead of at once. `systemClock` is itself a Clock, so `clock: systemClock` and
  `clock: systemClock()` mean the same; call it as `systemClock({ unref: true })` to keep a pending timer
  from holding a Node process open. `systemIds` and `systemRandom` are plain values.
- **every** is single-flight: a tick still running when the next falls due is skipped, never stacked, and the
  cadence does not drift with a tick's duration. A rejected or throwing tick goes to `onError`; without one it
  is rethrown asynchronously, as an uncaught error. The loop stops on cancel or abort.
- **jsonEqual** compares two JSON values deeply. Object key order does not matter, a key whose value is
  `undefined` counts as absent (as in `JSON.stringify`), and arrays compare in order. It is the one deep
  equality for stored bodies and snapshots; base owns it because base owns `Json`.
- **stableStringify** is `JSON.stringify` with object keys sorted at every depth, so two values that differ
  only in key order give the same text: the stable form of a snapshot file, and the comparison of values that
  may hold `toJSON` objects. A `__proto__` key stays an own key and is written.
- **Names, paths and text.** `isPlainName` and `isSafeRelativePath` are neutral string rules: a plain file name
  a person types, and a relative path that cannot leave the folder it is joined to (no empty, `.` or `..`
  segment, no backslash, NUL, leading `/` or drive prefix). `./tar` refuses archive members by the same rule.
  `decodeBase64url` reads what `encodeBase64url` and `randomToken` write, padding tolerated, and returns
  `undefined` for anything else. `escapeAttribute` makes text safe inside a quoted HTML or XML attribute.
- **backoffDelay** returns the wait before retry number `attempt`: the ceiling is
  `min(maxMs, baseMs * factor^(attempt - 1))`, `full` jitter draws from `[0, ceiling]`, `equal` from
  `[ceiling/2, ceiling]`, `none` returns the ceiling. `baseMs` 0 keeps the ceiling at 0 for every attempt, and
  `maxMs` stays below 2^48. `maxAttempts` counts every call, the first included: `maxAttempts: 4` allows four
  calls, so three retries, and `backoffDelay` returns `null` for retry 4. It is a whole number of at least 1;
  a policy that allows no call at all is a bug and throws an `InvariantError`. Without it there is no limit.
  `checkBackoffPolicy` runs the same validation on its own, so a package that takes a policy in its options
  refuses a malformed one when it is constructed, not at the first retry.
- **retry** runs a call that returns a `Result` until it succeeds, sleeping the policy's delays on the clock
  between calls, and returns the last failure once `maxAttempts` calls are spent. The call receives its
  1-based attempt number. `shouldRetry` classifies each failure: `false` gives up with it, `true` waits the
  policy's delay, and `{ delayMs }` waits that long instead, for example a parsed `Retry-After`. A given delay
  is not capped by `maxMs`, because waiting less than a server asked only earns another refusal; a hook that
  finds it too long returns `false`. It still counts toward `maxAttempts`. Without a hook every failure is
  retried. An abort before the first call or during a wait returns `aborted`; an abort during a call is the
  call's to handle. A throw or rejection is a bug and reaches the caller unchanged, and so is a malformed
  policy, which throws before the first call, or a `delayMs` that is not a finite number of at least 0.
  `retry` and `waitForSlot` wait on the clock they are given: with `systemClock({ unref: true })` a pending
  wait does not keep a Node process alive, so a script that only awaits one ends early. In a test on the fake
  clock, attach the handler to the returned promise before advancing the clock, or a throw surfaces as an
  unhandled rejection. Classification stays with the caller; the loop is base's:

  ```ts
  const policy: BackoffPolicy = { baseMs: 100, maxMs: 5_000, jitter: "full", maxAttempts: 4 };

  const result = await retry(() => fetchReport(id), {
    policy, clock, random, signal,
    shouldRetry: (f) =>
      f.kind === "unavailable" ? (f.retryAfterMs === undefined ? true : { delayMs: f.retryAfterMs }) : false,
  }); // at most 4 calls
  ```
- **KeyedLane** runs work for one key in call order, one at a time; keys never wait on each other. Each caller
  gets its own outcome, a rejection never wedges the lane, and a key is dropped once its lane is empty.
- **Limiter** runs at most `concurrency` at once and queues the rest in FIFO order. Beyond `maxQueue` it
  returns `busy`; an abort while queued frees the place and returns `aborted`. Once started, the work gets the
  signal and owns the abort; its rejection reaches the caller unchanged.
- **RateLimiter** counts how much starts per time window; **Limiter** bounds how much runs at once. They
  answer different questions and stay separate types: a limiter of 3 lets a fourth call start the moment one
  finishes, while a rule of 3 per minute refuses it until a minute after the first. A `take` is atomic over
  its rules, getting a slot in every rule or in none, and `refund` gives back exactly that ticket's slots, once.
  `rate_limited` names the refusing rule with the longest wait, and without other takes the instant
  `now + retryAfterMs` never moves later. `memoryRateLimiter` keeps a sliding window per rule name and key, at
  most `maxKeys` of them; when all are in use, `deny` refuses a take that needs a new one until one empties,
  and `evict-oldest` forgets the one taken from least recently. It serves one process; an implementation
  over a shared store passes the same contract. http-guard builds its inbound request rules on it; outbound
  callers use **waitForSlot**, which on `rate_limited` sleeps `retryAfterMs` on the clock and takes again. It
  returns `rate_limited` at once when the next slot lies past `maxWaitMs` from the start, and `aborted` when
  the signal ends a wait.
- **withTimeout** ends only the wait: on `timeout` or `aborted` the work is left to settle, and a later
  rejection is never unhandled. `sleep` and `withTimeout` with `Infinity` wait until aborted.
- **The network seams** are the shapes of the platform's fetch, WebSocket and EventSource. fetch and
  EventSource are passed in directly (`fetch: globalThis.fetch`); a WebSocket comes from `connect:
  systemWebSocket`. It is the platform WebSocket, except that a connection that fails before it opens
  (refused, unresolvable, rejected handshake) always reports `error` with `readyState` already CLOSED,
  then one `close` with code 1006 and `wasClean` false; `send` and `close` after the error are discarded.
  Node 22 never closes a refused connection, so systemWebSocket dispatches that close one macrotask after
  the error and drops a late native one. A connection dropped after it opened may close without a
  preceding `error` on Node 22.
- **errorCode** is the one way to read the code a platform error carries, such as Node's `"ENOENT"` or a
  driver's SQLSTATE. It returns the `code` property when it is a string, and `undefined` for anything else:
  no object, no `code`, a numeric code, or a `code` getter that throws. It never throws, so it is safe inside
  a `catch`. It is neutral, so the root, the Node subpaths and every package read codes the same way:

  ```ts
  try {
    return readFileSync(path, "utf8");
  } catch (e) {
    if (errorCode(e) === "ENOENT") return undefined;
    throw e;
  }
  ```

### ./pool

```ts
class ResourcePool<R extends { close(): Promise<void> }> {
  constructor(o: { clock: Pick<Clock, "now">; idleMs: number });
  use<T>(r: { key; group; mint(): Promise<R>; isStale?(r: R): boolean; keepOnError?(e: unknown): boolean },
    body: (r: R) => Promise<T>): Promise<T>;
  exclusive<T>(group: string, body: () => Promise<T>): Promise<T>;
  closeIdle(): Promise<void>; closeGroup(group: string): Promise<void>; closeAll(): Promise<void>;
  readonly warmKeys: readonly string[];
}
```

Keeps expensive resources (a browser, a database connection) warm between calls. Resources in one group are
mutually exclusive: at most one is warm and calls in the group never overlap, so asking for a second key closes
the first. A key belongs to one group; using it under another is a bug and throws an `InvariantError`. An idle
or stale resource is never handed out. A failed body closes the resource unless `keepOnError` keeps it; a
failed mint stores nothing. The pool starts no timers: call `closeIdle` on your own cadence (for example with
`every`) and `closeAll` on shutdown. `closeAll` lets calls already made run, then closes everything; a call
made after it is a bug. Keys never appear in errors, because a caller may build them from its own data.

### ./paths (Node)

```ts
function keelPaths(env: Record<string, string | undefined>, o: { home: string }): KeelPaths;   // { config; state; cache }
function ignoredPathVariables(env: Record<string, string | undefined>, roots?: (keyof KeelPaths)[]): { name: string; value: string }[];   // set but relative, so ignored
function ownDir(root: string, name: string): string;          // <root>/<name>, one lower-case segment
function keySegment(key: string): string;                     // any key as one safe file-name segment
function ensurePrivateDir(path: string): Result<string, PathFailure>;   // 0700, parents included; never a link
const NOT_OWNED_REASONS: readonly ["symlink", "foreign_owner"];
const PATH_ERRNOS: readonly ["EACCES", "EPERM", "EROFS", "ENOSPC", "ENOTDIR", "EIO", "other"];
const PathFailures: Failures<{ not_directory: { path: string }; not_owned: { path: string; reason: NotOwnedReason };
  unusable: { path: string; errno: PathErrno } }>;
function pathErrno(thrown: unknown): PathErrno;               // errorCode mapped onto PATH_ERRNOS, else "other"
```

Each root resolves in order: `$KEEL_<ROOT>_HOME`, then `$XDG_<ROOT>_HOME/keel`, then `~/.config/keel`,
`~/.local/state/keel` or `~/.cache/keel`. Empty and relative values are ignored. Each package writes only under
`<root>/<package or CLI name>/`; credentials, sessions, locks and leases go under state, never under cache.
`ensurePrivateDir` creates missing directories 0700 and narrows an existing one of this user's to 0700. It is
safe for a path in a shared folder such as `/tmp`, where another user may create it first: the last segment is
read without following a link, and a symbolic link or a directory another user owns is `not_owned` (`symlink`,
`foreign_owner`) and left unchanged. `pathErrno` maps a
thrown file-system error onto the closed `PathErrno` set, so a package that reports an unusable path (file-lock,
for one) types its errno the same way `ensurePrivateDir` does.

A file or directory named after something has two cases. A name a person types and reads back, such as a
session name, is checked with `isPlainName` (in the neutral root): one segment of letters, digits, `.`, `-` and `_`, starting with a
letter or digit, at most `maxLength` characters. A key that comes from data (a pool key, a device id, a
session key) goes through `keySegment`, which never refuses: lower-case letters, digits, `.` and `-` stay,
everything else, upper case and `_` included, becomes `_` plus two hex digits per UTF-8 byte, and so does a
leading `.` or `-`. Distinct keys give distinct segments, also where the file system ignores case; lone
UTF-16 surrogates count as U+FFFD. A segment over 64 characters keeps its first part and ends in `_h` and 32
hex digits of the key's SHA-256, so it stays under 100 characters.

```ts
const lock = join(ownDir(paths.state, "test-gate"), `${keySegment(poolKey)}.lock`);
// keySegment("iPhone 15/A") === "i_50hone_2015_2f_41"
```

### ./tar

```ts
const TAR_ENTRY_TYPES: readonly ["file", "directory", "symlink", "hardlink", "character-device", "block-device", "fifo"];
interface TarEntry { path: string; type: TarEntryType; mode: number /* & 0o7777 */; size: number;
  linkTarget?: string; body: ReadableStream<Uint8Array> }
const TarFailures: Failures<{ malformed: { offset; reason }; unsafe_path: { path; reason: TarUnsafeReason; target? };
  oversized: { offset; bytes; limit }; unsupported: { path; typeflag }; unreadable: {} }>;
function readTar(source: ReadableStream<Uint8Array>, visit: (entry: TarEntry) => void | "stop" | Promise<void | "stop">,
  o?: { gzip?: boolean; maxHeaderBytes?: number /* 65536 */ }): Promise<Result<{ entries: number }, TarFailure>>;
```

`readTar` reads an archive as it arrives and hands each entry to `visit`, one at a time, in archive order. A
body is a stream over the source itself, so an archive of several hundred megabytes passes through in a few
chunks of memory: pipe the body to disk inside the visitor; what it leaves unread is skipped, and the body
cannot be read after the visitor returns. `gzip: true` gunzips through the platform's `DecompressionStream`.
It reads ustar names with their prefix, pax `path`, `linkpath` and `size` records, and GNU long names and long
link names; a pax global header and a root `./` entry are skipped. `mode` is the archive's permission bits,
setuid and sticky included; what to keep is the caller's choice.

Hostile input ends the read with a typed failure, never a throw, and nothing after it is visited:

- `unsafe_path` (with its `reason`) for an absolute path or drive letter, a `..` segment, a backslash or NUL,
  an entry below an earlier symlink (`through-link`), a symlink whose target leaves the root
  (`link-escapes`) or passes through an earlier symlink, and a hardlink target that is not a safe archive path.
  `path` is always the member as written; when a link's target was refused, `target` holds that target.
  Paths are checked as written, so extract into a fresh directory.
- `oversized` for a pax or GNU long-name header above `maxHeaderBytes`.
- `malformed` for a bad header checksum, a bad number field or pax record, or an archive cut short. An
  archive that ends at a header boundary without its two zero blocks counts as complete.
- `unsupported` for any other entry type, such as a sparse file or a multi-volume header.
- `unreadable` when the source stream errors, a broken gzip stream included. This holds even when the error
  surfaces inside the visitor while it reads a body; any other throw from the visitor is a bug and reaches the
  caller.

```ts
const read = await readTar(response.body, async (entry) => {
  if (entry.type !== "file") return;
  await entry.body.pipeTo(Writable.toWeb(createWriteStream(join(dir, entry.path), { mode: entry.mode & 0o755 })));
}, { gzip: true });
```

`./testing/tar` builds archives in memory: `tarArchive(members)` writes ustar members as given, with no path
check, so a test can build a hostile one (`type`, `prefix`, `mode`, `link`, a `size` past the body, a bad
checksum); `tar({ path: body })` is the short form; `paxMember(records)` and `gnuLongName(name, "L" | "K")`
precede the member they rename; `tarStream(bytes, chunkSize)` serves the bytes in small chunks so a reader
meets every boundary.

## Seams

base defines them all: `clock`, `random`, `ids`, `fetch`, `event-source`, `web-socket` and `rate-limiter`,
listed in `keel.seams`. Each has a contract in `./testing` and a fake in `./testing/<seam>`. The rate
limiter's is not a second limiter: `fakeRateLimiter` is the real `memoryRateLimiter` on a fake clock, wired
together so a consumer's test gets it from one import.

```ts
// ./testing
clockContract, randomContract, idsContract, fetchContract, webSocketContract, eventSourceContract, rateLimiterContract
describeClockConformance(make, api, o?)   // and one wrapper per seam, always (make, api, o?)
// subjects: ClockSubject { clock; pass(ms) }, FetchSubject { fetch; origin; route; unreachable },
//           WebSocketSubject { connect; url; refusedUrl; next(): Promise<WebSocketPeer> },
//           EventSourceSubject { connect; url; next(): Promise<EventSourcePeer> },
//           RateLimiterSubject { create(full?: { maxKeys; whenFull }): RateLimiter; pass(ms) }

// ./testing/clock         fakeClock({ now? }): Clock & { advance(ms): Promise<void>; set(ms): void; pending(): number }
// ./testing/random        seededRandom(seed): Random
// ./testing/ids           sequentialIds(prefix = "id-"): IdSource
// ./testing/fetch         fakeFetch({ onUnhandled?: "throw" | "network-error" }): { fetch; on(method, match, handler); requests }
// ./testing/web-socket    webSocketHub(): { connect; sockets; last; next() }
// ./testing/event-source  eventSourceHub({ autoOpen? }): { connect; sources; last; next() }
// ./testing/rate-limiter  fakeRateLimiter({ clock?, maxKeys? = 1000, whenFull? = "deny" }): RateLimiter & { clock: FakeClock }
```

- `fakeClock().advance(ms)` fires every timer that falls due in order, with `now()` at each timer's due time,
  and lets pending promise callbacks run after each one by yielding one platform macrotask. It never measures
  time. The yield is a message on a `MessageChannel`, not a timer, so it costs microseconds per fired timer:
  advancing a 15 s `every` through a week (40,320 ticks) takes tens of milliseconds. A timer that throws rejects `advance`. Overlapping calls run one after the other, so two `advance(100)`
  move time by 200; advancing by `Infinity` is a bug.
- `set(ms)` jumps `now()` without firing anything. A timer the jump made overdue fires on the next `advance`,
  once, with `now()` reading the jumped time, not its due time. A running `every` arms one timer at a time, so
  after a jump it ticks once and then keeps its cadence from the jumped time; the ticks it skipped never fire.
  To see every tick of a long period, `advance` through it instead.

  ```ts
  const clock = fakeClock();
  const at: number[] = [];
  every(clock, 1_000, () => {
    at.push(clock.now());
  });
  await clock.advance(1_000); // at: [1000]
  clock.set(3_600_000);       // nothing fires; the tick due at 2000 is now overdue
  await clock.advance(2_500); // at: [1000, 3600000, 3601000, 3602000]
  ```
- `fakeFetch` answers through `on(method, match, handler)`, where match is a path starting with `/`, a full
  URL (a string or a `URL`, compared by href), a RegExp over the URL or a test; any other string is refused by
  `on` with an `InvariantError`. The latest matching route wins. An unrouted request rejects with an
  `InvariantError` (`"throw"`, the default) or a `TypeError` like an unreachable host (`"network-error"`).
  As with the platform, the response's `url` is the request URL without its fragment, an abort before the
  response rejects with the signal's reason, and an abort after it errors the body stream.
- `fakeRateLimiter` reads its own fresh `fakeClock()` unless given one; pass the test's clock to share time
  with other fakes, and `await limiter.clock.advance(ms)` to let a window pass. It is `memoryRateLimiter`
  itself, so it passes `rateLimiterContract` with the key-cap cases included.

  ```ts
  const limiter = fakeRateLimiter();
  const rule = { name: "send", key: "all", limit: 1, windowMs: 1_000 };
  await limiter.take([rule]);                 // ok
  await limiter.take([rule]);                 // rate_limited, retryAfterMs 1000
  await limiter.clock.advance(1_000);
  await limiter.take([rule]);                 // ok
  ```
- The hubs hand out fake sockets and sources with per-hub state, never static. The test plays the server:
  `open()`, `message()` or `emit()`, `serverClose()`, `fail()`. These deliver their events asynchronously, as
  the platform does, and resolve once the listeners have run, so `await socket.open()` is enough. `close()`
  moves to closing at once and reports `close` later; `send()` while connecting throws an `InvalidStateError`.

## Testing

- `test/*.contract.test.ts` runs every contract against the system implementation and the fake: the platform
  fetch, systemWebSocket and the platform EventSource against local servers in `test/support/servers.ts`. Node 22.18 and 26 have
  EventSource only behind `--experimental-eventsource`, so the root Vitest config passes that flag to the
  contract project; without it the EventSource contract file fails instead of skipping.
- The rate limiter contract covers an atomic multi-rule take, an exact refund, keys counted apart, a concurrent
  burst of N takes against limit L granting exactly L, a retry instant that never moves later, and `deny`
  versus `evict-oldest` when full. An implementation without a key cap skips the two cases that pass `full`.
  It runs against `memoryRateLimiter` and `fakeRateLimiter`.
- Table tests: backoff caps, each jitter mode at seeded values and `null` once `maxAttempts` calls are made;
  `retry`'s call times on the fake clock, its hook delay and stop, and `aborted` during a wait; `waitForSlot`
  waiting, its `maxWaitMs` bound and abort; `every` skips a
  slow tick; a rejected lane run leaves the next one unaffected; the limiter never exceeds its concurrency and
  returns `busy` beyond `maxQueue`; the pool cases; the `keelPaths` precedence, `ensurePrivateDir` modes and a refused link; `pathErrno` over the closed set;
  `errorCode` over codes, non-objects and a throwing getter; `jsonEqual` over key order, undefined keys and
  arrays; `stableStringify` over key order, `toJSON` and `__proto__`; base64url both ways; `escapeAttribute`;
  `checkBackoffPolicy` on its own; `isSafeRelativePath` over every refused form; `isPlainName` and `keySegment`
  over case, escapes, a leading dot and long keys; `readTar` over prefixes, pax and GNU names, modes and links, a body streamed in source-sized pieces,
  each hostile archive refused with its reason, a cut archive, and a source that fails under the visitor;
  systemWebSocket over a platform socket that never closes after an error reports CLOSED from the error on
  and discards send and close there, closes once with 1006, forwards a late native close at most once, and
  reaches close listeners added before and after the error.

## Lessons

- A per-key chain hangs on a settled tail, so one failure never wedges the work behind it, and each caller
  sees only its own outcome. Drop the key once its last run settles, checking identity so a slower
  predecessor does not remove a newer tail; otherwise the map grows one entry per key forever.
- A scheduler must never overlap its own ticks: skip a tick that falls due while the last still runs.
- A timeout ends the wait, not the work. Keep a handler on the work so a late rejection is not unhandled.
- A fake socket that fires `close` synchronously inside `close()`, or delivers events synchronously, hides
  ordering bugs the platform would show. The fakes follow the platform's transitions and are checked against
  it by the same contract.
- Fakes with static instance lists leak between tests; every fake keeps its state per instance.
- A limiter's queue must be bounded and abortable, and a finished run hands its place straight to the next
  waiter, or a new caller can slip past the queue and exceed the concurrency.
- A retry count that leaves out the first call reads one call short: `maxAttempts` counts calls. A
  hand-rolled loop gets this wrong, so the loop lives in base and callers bring only the classification.
- A rate limiter that checks its rules one at a time spends a slot in the first rule when the second refuses.
  The take is atomic, and a refund removes exactly the ticket's own slots.
- A pool of warm resources starts no timers; the caller drives idle expiry, which keeps it testable on a fake
  clock. A resource is removed from the pool before it is closed, so a failing close never leaves a
  half-dead entry to hand out again, and keys stay out of errors.
- Reading the code off a thrown error looks too small to share, so every package writes its own and they
  drift: one returns any value, one only strings, one maps to its own set. The read and the mapping onto
  `PathErrno` each live once in base.
- A key turned into a file name needs an escape that is injective even where the file system ignores case,
  or two keys share one lock. Each package that wrote its own kept a different alphabet; one encoder lives
  beside `ownDir`.
- A tar reader that holds the archive in memory cannot unpack a package of several hundred megabytes, and one
  that only checks `..` still writes through a symlink an earlier entry planted. Bodies are streams, and every
  path and link target is checked against the symlinks seen so far.
- Defaults for machine paths come from one place, with state kept apart from cache: a lock or a session in a
  cache directory is deleted by the first cleanup.
