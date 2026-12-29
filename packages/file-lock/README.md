# @keel-kit/file-lock

## Purpose

The one cross-process lock in keel. A lock is a directory made by `mkdir`, with a 0600 holder record inside
that names who holds it. Staleness is judged in one of two declared modes: pid evidence, or progress (a
heartbeat that moves the record's mtime). Release goes by token, so a process whose lock was reclaimed never
removes the next holder's. Every file-system condition comes back as a typed `Result`; the lock never throws
for one, and never leaves a lock nobody can reclaim. It carries no supervisor exit codes: deciding what a
refused process does is the caller's.

Device leases are not locks and are not handled here.

## Install

```sh
pnpm add @keel-kit/file-lock @keel-kit/base @keel-kit/log @keel-kit/result zod
pnpm add -D @keel-kit/contract-kit   # only for the contracts in @keel-kit/file-lock/testing
pnpm add pino                        # only to log through @keel-kit/log/pino
```

Pin exact versions in applications. Available once keel's packages are published. Node 22.18 or newer.

| Entry | Platform | Imports |
|---|---|---|
| `@keel-kit/file-lock` | node | `node:fs`, `node:os`, `@keel-kit/base`, `@keel-kit/log`, `@keel-kit/result`, `zod` |
| `@keel-kit/file-lock/testing` | node | `@keel-kit/contract-kit` (optional peer) |
| `@keel-kit/file-lock/testing/probe` | node | nothing |

## API

```ts
interface LockHolder { readonly pid: number; readonly host: string; readonly instanceId: string;
  readonly startedAt: number; readonly token: string; readonly label?: string; readonly childPid?: number }
type LockHolderInfo = Omit<LockHolder, "token">;          // what contended and onWait carry
const LockHolderSchema: z.ZodType<LockHolder>;            // the record's file schema; unknown keys are stripped
const LockHolderInfoSchema: z.ZodType<LockHolderInfo>;    // the same without the token, which it strips
type Liveness = { readonly mode: "pid" }
  | { readonly mode: "progress"; readonly staleAfterMs: number; readonly autoHeartbeatMs?: number };

interface LockOptions {
  readonly path: string; readonly liveness: Liveness;
  readonly label?: string;             // e.g. "build of target-a"; recorded through lockLabel
  readonly orphanAfterMs?: number;     // default 10_000
  readonly isAlive?: (pid: number) => boolean;   // default kill(pid, 0); EPERM counts as alive
  readonly host?: string; readonly pid?: number; readonly instanceId?: string;  // default: once per process
  readonly clock?: Clock; readonly random?: Random; readonly logger?: Logger;
  readonly heartbeatClock?: Clock;     // schedules the auto heartbeat; default systemClock({ unref: true })
  readonly beforeReclaim?: () => void; // test seam
}
interface AcquireOptions extends LockOptions {
  readonly pollMs?: number;            // default 250
  readonly order?: "any" | "arrival";  // default "any": whoever polls first
  readonly signal?: AbortSignal;
  readonly onWait?: (holder: LockHolderInfo | undefined) => void;   // without the token
}

const LockFailures: Failures<{
  contended: { holder?: LockHolderInfo };   // never the token: it alone releases the lock
  unusable: { path: string; errno: "EACCES" | "EPERM" | "EROFS" | "ENOSPC" | "ENOTDIR" | "EIO" | "other" };
  aborted: {};
}>;
type LockFailure = FailureOf<typeof LockFailures>;
type LockErrno = PathErrno;                 // the errno set of @keel-kit/base/paths

interface LockHandle { readonly token: string; readonly holder: LockHolder; readonly lost: boolean;
  heartbeat(): boolean; setChild(pid: number): void; release(): void }

function tryAcquire(o: LockOptions): Result<LockHandle, LockFailure>;
function acquire(o: AcquireOptions): Promise<Result<LockHandle, LockFailure>>;
interface ReleaseOptions { readonly orphanAfterMs?: number; readonly clock?: Clock; readonly logger?: Logger }
type Released = "released" | "deferred" | "gone";
function releaseByToken(path: string, token: string, o?: ReleaseOptions): Result<Released, LockFailure>;
function readHolder(path: string): LockHolder | undefined;
function describeHolder(h: LockHolderInfo): string;   // "pid 123 (child 456) on <host> since <ISO>, <label>"
function lockLabel(text: string): string;   // the label as recorded: one line, a URL as "[url]", credentials redacted
const LABEL_URL_TEXT = "[url]";

interface Probe { readonly host: string; readonly pid: number; readonly instanceId: string;
  readonly isAlive: (pid: number) => boolean }
function systemProbe(): Probe;              // os.hostname, process.pid, a per-process instanceId, kill(pid, 0)
```

```ts
const lock = await acquire({
  path: join(state, "my-tool", "build.lock"),
  liveness: { mode: "progress", staleAfterMs: 300_000, autoHeartbeatMs: 30_000 },
  label: "build of target-a",
  signal,
  onWait: (h) => log.info("lock.waiting", { on: h === undefined ? "unknown" : describeHolder(h) }),
});
if (!lock.ok) return lock;                  // contended (tryAcquire only), unusable or aborted
process.once("exit", () => lock.value.release());
for (const s of ["SIGINT", "SIGTERM"] as const) process.once(s, () => process.exit(128 + os.constants.signals[s]));
try { await build(); } finally { lock.value.release(); }
```

A process that recorded a lock as `{ path, token }` and holds no handle for it, such as a supervisor
tearing down what a session claimed, releases it by token:

```ts
const r = releaseByToken(claim.path, claim.token, { logger });
if (!r.ok) log.warn("lock.not_released", { kind: r.error.kind });   // contended: someone else holds it now
```

Node runs `exit` handlers on a normal exit and on `process.exit()`, but not when SIGINT or SIGTERM ends the
process with Node's default handling. The signal handlers above turn those signals into `process.exit()` so the
release runs. A process that dies without releasing (SIGKILL, a crash, no handlers) still leaves no lock nobody
can reclaim: once its pid and child are dead the next acquirer on the same host reclaims it (precedence row 3),
and in progress mode a lock whose heartbeat stopped is reclaimed after `staleAfterMs` (row 5).

### Mechanics

- **Acquire** is `mkdir(path, 0700)`, which is atomic; the parent is created 0700 when missing. The record
  `holder.json` is written inside at 0600 by temp file plus rename, with its mtime set to the clock's now
  before it appears.
- **The reclaim mutex** `<path>.reclaim` is a directory. Whoever moves or rewrites a lock that is held
  holds it: a reclaim, a release and `setChild`. A plain acquire only ever `mkdir`s a free path and needs
  none. A mutex older than `orphanAfterMs` belongs to a process that died inside it and is removed.
- **Reclaim**: inside the mutex the lock is read again and must be unchanged (same directory, token and
  heartbeat). Then it is renamed to `<path>.stale-<token>` and removed. A heartbeat that lands after that
  re-read does not save it: it was stale when judged. If a different directory moved (something outside
  this protocol replaced the lock), it is renamed back and the attempt reports `contended`; if that rename
  fails, the displaced directory is removed and `file_lock.restore_failed` is logged, so nothing is stranded.
- **Release** first reads the record. A record that is missing or carries another token is left untouched,
  not even renamed for a moment, and the handle reports `lost`. When the record is ours, release takes the
  mutex, checks the token again, renames the directory to `<path>.released-<token>` and removes it. If
  another process keeps the mutex through a short run of attempts, or the rename fails, release empties its
  own record through the descriptor that proved it ours (never by name) and logs `file_lock.release_deferred`.
  The lock then ages out as an orphan after `orphanAfterMs` (row 6). Release is synchronous and safe in an
  exit handler. A second call does nothing.
- **releaseByToken** runs the same release without a handle, so a process that recorded `{ path, token }`
  can release a lock another process took. It reads the record first and leaves one that does not carry the
  token untouched: another token gives `contended` with that holder, and a directory without a readable
  record (an acquirer mid-write, or a release already deferred) gives `contended` without one. A missing
  lock is confirmed inside the mutex and gives `gone`. A matching record is released inside the mutex as
  above and gives `released`; when the mutex stays busy or the rename fails, the record is emptied through
  its descriptor and the result is `deferred`, and the lock ages out after `orphanAfterMs`. A reclaim that
  is moving the lock at that moment wins, and the record it moves is the emptied one. A record this process
  cannot read gives `unusable`. It is synchronous, safe in an exit handler, and never throws for a
  file-system condition; a relative path, an empty token or a non-positive `orphanAfterMs` throws an
  `InvariantError`. It does not touch a handle another process holds; that handle reports `lost` on its
  next look.
- **Heartbeat** opens the record, checks the token and moves the mtime through the same descriptor, so a
  reclaimer's new record is never touched. With `autoHeartbeatMs`, base's `every` beats until release or
  loss, on `heartbeatClock`. That defaults to `systemClock({ unref: true })` whatever `clock` is, so the
  beat never holds a process open. Tests pass their fake clock as `heartbeatClock` to drive it. Waiting in
  `acquire` uses `clock`, which is referenced.
- **setChild** rewrites the record with `childPid`, by temp file plus rename, inside the mutex and only while
  the token is still ours. While another process keeps the mutex it records nothing and logs
  `file_lock.set_child_failed`. Use it when the lock holder is a wrapper that starts the real work in a child.
- **lost** reads the record: true once it carries another token, or is missing. A missing record is
  confirmed inside the mutex first, so a lock that was only moved for a moment is not lost; while another
  process holds the mutex the answer waits for the next look. Once true it stays true, and the auto
  heartbeat stops.
- **Label**: the record is readable by anyone who can read the directory, so the lock writes every label
  through `lockLabel` and never refuses one. Line breaks and the blanks around them become `; `, a URL (or a
  bare `://`) becomes `[url]` (a `;` that ends its word stays after it), and any credential shape
  `@keel-kit/log/redact` knows becomes `[redacted]`: `deploy to https://host.example/x` is recorded and
  described as `deploy to [url]`. The handle's `holder` carries the label as recorded.
- **Refusals carry no token.** A `contended` failure and `onWait` name the holder as `LockHolderInfo`, the
  record without its token, and the failure's message is `describeHolder`'s line. The token alone is enough
  for `releaseByToken`, so a refusal can be logged, shown or sent as it is. `readHolder` returns the whole
  record, token included, as the file holds it.
- **acquire** tries, then sleeps `pollMs` on the clock and tries again. `onWait` is called on the first
  refusal and whenever the holder's token changes. An already aborted signal, or an abort during a wait,
  gives `aborted`; there is no wait-timeout kind.
- **Arrival order.** With `order: "arrival"` every caller first writes an empty ticket file, named by the time
  it arrived, into `<path>.queue`, and only the oldest live ticket tries the lock. A waiter marks its ticket on
  every poll. One left unmarked for `orphanAfterMs`, or ten polls if that is longer, belongs to a dead or
  stopped waiter and is skipped; a waiter that resumes gets its place back. The last waiter to leave removes
  the folder. The order holds among callers on one clock that all ask for it: `tryAcquire`, or `acquire`
  without the option, can still take a free lock ahead of them. The lock itself is the same `mkdir`, so a wrong
  order never gives two holders.

### Precedence

The same rules apply in both modes; the first match wins.

1. Our host and pid with another instanceId: a previous life (a restarted container), so reclaim.
2. Our host, pid and instanceId with another token: `contended`. There is no re-entrancy.
3. Same host, and both pid and childPid are dead: reclaim.
4. Pid mode: a live pid or childPid holds, and a foreign host always holds.
5. Progress mode: an mtime older than `staleAfterMs` is reclaimed even when the pids look alive. A foreign
   host is judged on progress only.
6. A missing or unreadable record holds while the lock directory is younger than `orphanAfterMs`, then is
   reclaimed.

Times are compared in whole milliseconds. A file system with one-second times reads a fresh heartbeat up to a
second old; keep `staleAfterMs` well above that.

### Errors

`unusable` carries the path and an errno from a closed set; codes outside it are `other`. A file at the lock
path, or as its parent, gives `ENOTDIR`. A record that exists but this process cannot read (`EACCES`, `EIO`,
out of descriptors) gives `unusable` too; it is never taken for a missing record, which would reclaim a live
lock. `releaseByToken` reports the same. A malformed option is a bug and throws an `InvariantError`: a relative
path, a `staleAfterMs` or `orphanAfterMs` that is not positive, an
`autoHeartbeatMs` not below `staleAfterMs`, a pid that is not a positive whole number.

Logged events (all through `logger`, none by default): `file_lock.reclaimed` (warn: reason, precedence row,
holder), `file_lock.lost`, `file_lock.unusable`, `file_lock.reclaim_mutex_stale`, `file_lock.heartbeat_failed`,
`file_lock.set_child_failed`, `file_lock.read_failed`, `file_lock.cleanup_failed`,
`file_lock.release_deferred` (warn), `file_lock.restore_failed` (error) and `file_lock.release_failed` (error;
a safety net that keeps `release` from ever throwing, not expected to fire).

## Seams

- **probe**: `host`, `pid`, `instanceId` and `isAlive`, passed as the four options of the same names. The
  fake is `fakeProbe` in `./testing/probe`; spread it into the options.
- **Clock** and **Random** from `@keel-kit/base` (the clock judges age and stamps heartbeats; the random
  source mints tokens); their fakes are base's.
- **Logger** from `@keel-kit/log`: `createLogger` from `@keel-kit/log/pino` (which needs `pino` installed),
  `createJsonLogger` from `@keel-kit/log/json` (no dependencies), `noopLogger` (the default), or
  `memoryLogger` from `@keel-kit/log/testing/logger` in tests. A hand-written logger implements the whole
  `Logger` interface, `child(fields)` included, which returns a `Logger`; the lock itself only calls `warn`
  and `error`.
- **heartbeatClock**: the clock the auto heartbeat is scheduled on; its fake is base's fake clock.
- **beforeReclaim**: called inside the reclaim mutex, after the re-read and just before the stale lock moves
  aside. Tests use it to run a second reclaimer at the worst moment.

There is no fake lock. Use the real lock on a temporary directory.

```ts
// ./testing
fileLockContract: Contract<FileLockSubject>
describeFileLockConformance(make, api, o?)
interface FileLockSubject {
  readonly dir: string;                      // fresh and empty per case
  options(path: string): LockOptions;        // must spread in probe and clock
  readonly probe: FakeProbe;
  readonly clock: FakeClock;                 // start it at or before the real time
  readonly unusable?: { EACCES?: string; EROFS?: string; ENOSPC?: string };   // staged lock paths
}
probeContract: Contract<ProbeSubject>        // { probe; deadPid; otherLivePid }
describeProbeConformance(make, api, o?)

// ./testing/probe
fakeProbe({ host?, pid?, instanceId?, alive?: Set<number> }): FakeProbe   // FakeProbe = Probe & { alive }
```

`fakeProbe` defaults to host `fake-host`, pid 1000, instanceId `fake-instance`, and only pid 1000 alive. It
keeps the `alive` set it is given: delete a pid to let that process die.

## Testing

- `test/file-lock.contract.test.ts` runs `fileLockContract` with the fake probe and fake clock on a real
  directory under `os.tmpdir()` (the system temp volume, such as APFS on macOS) and on `/dev/shm`
  where the platform has a tmpfs. It has one case per precedence row and branch, plus: two acquirers give
  one winner; two waiters reclaiming one stale lock give one winner (the second runs inside the first's
  `beforeReclaim`); a stale reclaim mutex is cleared; a SIGKILLed wrapper with a live child keeps the lock
  until the child dies; a foreign-token release is a no-op (nothing beside the lock is renamed, made or
  removed, checked by the parent directory's mtime) and a reclaimed handle reports `lost`; `releaseByToken`
  removes a lock whose record carries the token and then reports `gone`, gives `contended` and touches
  nothing for another token or after a reclaim, defers when it meets a reclaim of the same lock (the reclaim
  wins) or a busy mutex (the lock ages out), leaves a directory without a record alone, and gives
  `unusable:EACCES` for a record it cannot read; a release that
  meets a busy mutex leaves an orphan that ages out; a lock moved aside for a moment is not lost and keeps
  its heartbeat; `setChild` records nothing while the mutex is held; a label is recorded on one line without
  a URL or a credential; a refusal from `tryAcquire`, `releaseByToken` and `onWait` names the holder without
  its token, in the failure, its message and its wire form (every contended outcome is also checked for a
  token); a record this process cannot read
  gives `unusable:EACCES`, never a reclaim (skipped as root); release leaves nothing behind; the record and its modes (0600 file, 0700 directory); the auto heartbeat; `acquire`
  waiting and aborting; `ENOTDIR`; and `EACCES`, `EROFS` and `ENOSPC` on staged paths. The same file runs
  `probeContract` on `systemProbe` and `fakeProbe`.
- `EROFS` and `ENOSPC` need a read-only mount and a full volume, so the Vitest run skips them with that
  reason. `test/fixtures/staged-volumes.node.ts` runs the whole contract under `node:test` where they can be
  mounted, for example in a container as a non-root user:

  ```sh
  docker run --rm --user 1000:1000 -v "$PWD":/keel:ro \
    --tmpfs /scratch:rw,mode=1777 --tmpfs /ro:ro,mode=1777 --tmpfs /full:rw,mode=1777,size=64k \
    node:26-alpine sh -c 'dd if=/dev/zero of=/full/fill bs=4096 2>/dev/null;
      cd /keel/packages/file-lock && node --conditions=keel-source test/fixtures/staged-volumes.node.ts /scratch /ro /full'
  ```
- `test/process.test.ts` uses real processes and the system probe: a wrapper started with
  `--conditions=keel-source` takes the lock, starts a child and records it; after the wrapper is SIGKILLed
  the lock stays held until the child is killed. The test process releases a live wrapper's lock by the
  token it printed, after a wrong token was refused. Three processes released at once onto one stale lock give
  exactly one winner and leave no stray directories. A child holding a progress lock with an auto
  heartbeat, given a referenced `systemClock()` as its `clock`, exits by itself.
- `test/release.test.ts` covers the options `releaseByToken` rejects as bugs and its
  `file_lock.release_deferred` event.
- `test/queue.test.ts` covers arrival order: waiters that poll at different rates are served as they arrived, a
  newcomer does not overtake a waiter, and an aborted or stopped waiter holds nobody up.
- `test/judge.test.ts` holds the precedence table on its own, one test per row and branch, boundaries
  included. `test/holder.test.ts` covers `describeHolder`, `readHolder`, `lockLabel`, the wire form of the
  failures, the errno mapping and every option rejected as a bug.

## Lessons

- A lock nobody can reclaim is worse than no lock. Every holder record is judged, and every judgement ends in
  "held" or "reclaim"; an unreadable record and an abandoned reclaim mutex age out too.
- A pid answers whether something is still there, not whether it is still the holder: pids are recycled,
  and a restarted container often gets the same small pid. A per-process instanceId tells a previous life
  apart from the live holder.
- A pid means nothing on another host. A foreign holder is judged on progress, or held.
- Progress, not age, is the second signal: a long job that keeps stamping a heartbeat is alive however long
  it runs, and the stale bound covers only the gap between two stamps.
- A lock taken by a wrapper must stay held while the wrapper's child runs, even if the wrapper is killed:
  record the child and count it as alive.
- An empty or half-written record is a holder mid-acquire, not a corpse. Writing it by temp file plus rename
  avoids half-written records, and the directory's age bounds the rest.
- Unlink plus exclusive create cannot reclaim safely: two reclaimers can both win. A reclaim mutex, a re-read
  inside it, and a rename that is checked and undone when it moved the wrong lock close that race.
- Release and heartbeat compare a token, never a pid: a holder whose lock was reclaimed must neither remove
  nor keep alive the next holder's lock. A heartbeat moves the mtime through the descriptor it checked.
- The process that tears a lock down is often not the one that took it. Release by path and token runs the
  holder's own release protocol, so a supervisor never needs a private copy of the token check.
- Check ownership before moving anything. Renaming a lock aside to inspect it, then putting it back,
  leaves the path free for a moment, and any acquirer's `mkdir` wins in that moment. Every move or rewrite
  of a held lock goes through one mutex, after a check inside it.
- A reader's own I/O failure is not a missing record. Only "absent" or "not a record" may be judged by the
  directory's age; anything else is reported, or a live lock is reclaimed.
- Loss is confirmed before it is final: a missing record seen once can be a move in progress.
- A timer that must not hold a process open is unref'd by the code that owns it, not by whichever clock a
  caller happened to pass.
- A lock never throws for a file-system condition. A read-only, full or foreign-owned directory comes back
  as `unusable` with the errno, so the caller can say what to fix instead of crashing.
- A lock records a label for its "waiting on" message, never a URL or a secret: the record is readable by
  anyone who can read the directory. The lock redacts the label itself rather than refusing it, so no
  caller needs its own copy of the rules.
- A token is a capability: whoever has it can release the lock. Refusals name the holder without it, so
  logging a failure as it is never hands the lock to a reader of the log.
- `flock` and `fcntl` locks are unreliable on network home directories, are lost across fork, and name no
  holder, so this lock uses `mkdir` and a record.
- On the file systems measured (APFS, and a named volume inside a container), every heartbeat moved the
  record's mtime and a second process saw it within 1 ms; the record needs no heartbeat field. Network home
  directories are not measured.
