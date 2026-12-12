# @keel-kit/jobs

## Purpose

Storage-neutral background work, in three pieces:

- `dueSlots`: which stored cron schedules owe a slot now, computed purely, with bad schedules reported
  instead of thrown.
- `startTicker`: fires cron slots on a cadence, one pass at a time, and records a liveness beat only after a
  pass that completed.
- `runLeases`: claims, renews, settles and cleans up leased runs behind the `LeaseStore` seam, and keeps the
  cleanup retry policy in the runner.

The package is platform neutral. It never reads the platform clock or random source: time and randomness come
in as base's `Clock` and `Random`. General periodic work, such as pruning, belongs on base's `every` or an
app's lifecycle; the ticker exists only for cron slots.

## Install

```sh
pnpm add @keel-kit/jobs @keel-kit/base @keel-kit/cron @keel-kit/log @keel-kit/result zod
pnpm add -D @keel-kit/contract-kit   # only for the contract in @keel-kit/jobs/testing
```

base, cron, log and result are peers, and zod is a peer of result. List every one of them in your own
`package.json`, as the line above does, and pin exact versions in applications: pnpm installs a missing peer
on its own, but then nothing pins its version. Available once keel's packages are published. Node 22.18 or
newer.

| Entry | Platform | Imports |
|---|---|---|
| `@keel-kit/jobs` | neutral | `@keel-kit/base`, `@keel-kit/cron`, `@keel-kit/log`, `@keel-kit/result` (`./invariant`) |
| `@keel-kit/jobs/testing` | neutral | `@keel-kit/contract-kit` (optional peer) |
| `@keel-kit/jobs/testing/lease-store` | neutral | nothing at run time |

## API

```ts
interface Schedule { name: string; cron: string; zone: string; enabledAt: number }
interface DueSlot { name: string; slot: number; key: string }            // fire must be idempotent on key
interface InvalidSchedule { name: string; failure: CronFailure }
interface DueSlots { due: DueSlot[]; invalid: InvalidSchedule[] }
function dueSlots(s: readonly Schedule[], nowMs: number, o: { lookbackMs: number }): DueSlots;

interface TickerOptions { everyMs: number; clock: Clock; tick(nowMs: number): Promise<number>;
  beat?(nowMs: number): Promise<void>; logger?: Logger }
interface Ticker { stop(): Promise<void>; runNow(): Promise<{ fired: number }> }
function startTicker(o: TickerOptions): Ticker;

const LEASE_OUTCOMES: readonly ["completed", "failed", "stopped", "interrupted"];
type LeaseOutcome = (typeof LEASE_OUTCOMES)[number];
interface Leased<P = Json> { id: string; tenant?: string; attempt: number; cleanupAttempts: number;
  payload: P; leaseUntil: number }
interface LeaseStore<P = Json> {
  claim(worker: string, limit: number, leaseMs: number): Promise<Leased<P>[]>;
  renew(worker: string, ids: readonly string[], leaseMs: number): Promise<Map<string, { stopRequested: boolean }>>;
  settle(worker: string, id: string, outcome: LeaseOutcome, result?: Json): Promise<boolean>;
  reapExpired(worker: string, limit: number, leaseMs: number): Promise<Leased<P>[]>;
  scheduleCleanup(worker: string, id: string, nextAt: number | null): Promise<boolean>;
  markCleaned(worker: string, id: string): Promise<boolean>;
}
interface JobContext { signal: AbortSignal; stopRequested(): boolean; attempt: number }
interface CleanupContext { signal: AbortSignal }
interface HandleResult { outcome: Exclude<LeaseOutcome, "interrupted">; result?: Json }
interface RunLeasesOptions<P> { store: LeaseStore<P>; worker: string; leaseMs: number; renewEveryMs: number;
  pollMs: number; concurrency: number; cleanupConcurrency?: number; callTimeoutMs?: number; clock: Clock;
  random: Random; wake?(fn: () => void): Cancel;
  handle(job: Leased<P>, ctx: JobContext): Promise<HandleResult>; onLost(job: Leased<P>): void;
  cleanupReaped(job: Leased<P>, ctx: CleanupContext): Promise<boolean>; cleanupBackoff: BackoffPolicy;
  logger?: Logger }
interface LeaseRunner { stop(graceMs: number): Promise<void>; readonly running: number; readonly cleaning: number }
function runLeases<P>(o: RunLeasesOptions<P>): LeaseRunner;
```

### dueSlots

For each schedule, the newest slot in `[nowMs - lookbackMs, nowMs]` in the schedule's own zone, unless it
lies before `enabledAt`; a slot at exactly `enabledAt` fires. A cron expression that does not parse is
reported under `invalid` with cron's failure (`syntax`, `out_of_range` and so on); a zone that is not an IANA
name, a fixed offset such as `+01:00` included, is reported as `bad_zone`. The other schedules still run, so
one bad stored row never stops the pass. A non-finite `nowMs` or a negative lookback is a bug and throws
`InvariantError`.

Daylight saving follows cron's rules: a wall-clock time that does not exist, in the hour skipped in spring,
never fires that day (a `30 2 * * *` schedule in a central European zone has no slot on the spring change
day), and a time that occurs twice, in the hour repeated in autumn, fires once, at its first occurrence.

### startTicker

Runs a pass at once and then every `everyMs`. A pass that falls due while the last one still runs is skipped, not
stacked. `beat` runs after a pass whose tick resolved and never after one whose tick failed, so a beat proves
that slots are being fired, not merely that a timer runs. A failed tick or beat is logged
(`jobs.tick_failed`, `jobs.beat_failed`) and the cadence continues. `runNow()` runs a pass at once, or joins
the one in flight, and rejects with what the tick or the beat threw; after `stop()` it runs nothing and
resolves `{ fired: 0 }`. `stop()` resolves once the pass in flight has ended.

```ts
import { systemClock } from "@keel-kit/base";
import { dueSlots, startTicker } from "@keel-kit/jobs";

const ticker = startTicker({
  everyMs: 20_000,
  clock: systemClock(),
  tick: async (now) => {
    const { due, invalid } = dueSlots(await schedules.enabled(), now, { lookbackMs: 2 * 60_000 });
    for (const bad of invalid) logger.warn("schedule.invalid", { name: bad.name, kind: bad.failure.kind });
    let fired = 0;
    for (const slot of due) if (await runs.insertOnce(slot.key, slot.name)) fired += 1;  // unique on key
    return fired;
  },
  beat: (now) => heartbeat.record(now),
  logger,
});
```

Keep `everyMs` well below the lookback, so a pass that lands late still finds its slot; the key stops a slot
from firing twice when two ticks, or two processes, see it.

### runLeases

- **Claim.** On start, every `pollMs`, whenever `wake` calls back, and whenever a run finishes, the runner
  takes runs due for cleanup with `reapExpired`, up to its free cleanup slots, starts the cleanup of each
  without waiting for it, and claims up to `concurrency` minus the runs in hand. One claim and one reap are
  in flight at a time: a poll that finds one still unanswered asks for nothing more of that kind, and the
  runner polls again once it answers. The first claim and the first reap ask for one run each, and once
  one answers in time the next of its kind asks in full at once, so a first call that pays for opening a
  connection risks one run at most. Below the latency limit (see Choosing the settings) slowness costs
  throughput only; above it nothing is handled and one run per probe goes to cleanup unstarted.
- **Cleanup slots.** Cleanups run beside the handlers, never in a handler's place: at most
  `cleanupConcurrency` at once, by default half of `concurrency`, rounded up. A cleanup put off behind its
  own handler takes a slot, and so does a call whose reap was lost, until it returns, since it still runs.
  A slow or stuck cleanup therefore holds up neither the poll nor claiming. Cleanups that never return
  keep their slots, and with every slot taken the runner reaps nothing more and leaves due runs to other
  workers.
- **Run.** `handle` gets the run and a context with its `attempt`, an abort `signal` and `stopRequested()`.
  Its outcome and result are settled with `settle`. A handler that throws settles `failed` with no result;
  the error goes only to the `jobs.job_failed` log event. To keep the error with the run, catch it in the
  handler and return `{ outcome: "failed", result: { error: String(err) } }` or a shape of your own.
- **Renew.** Every `renewEveryMs`, which must be shorter than `leaseMs`, the runner renews the leases it
  holds: running handlers, runs whose outcome is still being settled, and reaps. `renewEveryMs` also sets
  two other bounds: it is the default `callTimeoutMs`, so by default a settle or record is written again,
  and stop's writes end, one renewal interval after they were made; and a claim or reap must answer with
  more than `renewEveryMs` of its lease left for its runs to be used. A run the store leaves out of the
  answer is lost: its signal aborts, `onLost` is called and its outcome is never settled. Each run has a
  timer at the time its last confirmed lease ends, measured from before the renewal call on the runner's
  own clock and moved on by every confirmed renewal. When renewals keep failing or hang, that timer gives
  the run up at that moment, not at the next renewal tick, so its signal aborts before another worker can
  reap the run. A renewal still unanswered at the next tick is logged as `jobs.renew_failed` (warn) with a
  `timeout` failure and the tick renews afresh, so one stuck call never silences renewal; its answer still
  counts if it comes, since the lease it confirms runs from before it was sent. A handler that ignores
  the signal keeps running; its outcome is never settled. A stop request the store reports makes
  `stopRequested()` true; the handler winds down and returns `stopped`. It does not abort the signal.
- **Settle.** A handler's outcome is written with `settle` while the run is renewed. An attempt that throws,
  or has not answered within `callTimeoutMs`, is logged as `jobs.settle_failed` (warn) and made again, after
  `pollMs` or `callTimeoutMs`, whichever is shorter, when it threw, for up to `leaseMs` after the handler
  returned, since the run keeps a handler slot meanwhile. No attempt is given up on: any that answers true
  records the outcome, also after a later one was answered false because the first had already taken
  effect. The run counts as lost (`jobs.lease_lost` with `settle`, at error, and `onLost`) only when
  every attempt has answered and none recorded it: the store refused it, or the attempts kept failing
  until `leaseMs` ran out or the lease ended. When the lease ends with an attempt still unanswered, the
  runner waits `callTimeoutMs` more, then logs `jobs.settle_unconfirmed` (warn), frees the slot and lets
  that answer decide: `jobs.settled`, or `onLost`. If stop resolves first, the run is logged as
  `jobs.settle_unrecorded` (error). Each run gets one of these outcomes, logged once.
- **Store calls.** Every store call must settle, with an answer or an error. A claim or reap is waited for
  as long as its runs could be of use, `leaseMs`; one unanswered by then is logged as `jobs.poll_failed`
  with a `timeout` failure and the runner may ask again. One that answers late is still used while its
  leases, measured from before the call on the runner's clock, have more than `renewEveryMs` left, so a
  renewal falls inside them; otherwise its runs are left to lapse and are reaped later, and no handler or
  cleanup starts for them. Either is logged as `jobs.answered_late` with the time it took and how many
  runs were used and left to lapse, when it took longer than `callTimeoutMs` or left any to lapse.
  The seam has no call that hands a claimed run back, so a run from a claim that answered too late waits
  out its lease, is reaped and goes to `cleanupReaped` without its handler ever starting; that is where
  the app enqueues a new run for the work. Its `attempt` shows it was claimed.
- **Probes.** A claim that answers too late to use, or not within `leaseMs`, makes the runner back off:
  the next claim asks for one run, a probe, no sooner than `backoffDelay` of a policy that starts at
  `pollMs`, doubles with every such answer in a row and stops growing at `leaseMs`. Probes go out on the
  poll, one at a time, until one answers in time; claiming then returns to full at once. Above the limit
  the waste is one run per probe. The runner logs `jobs.store_too_slow` when it starts probing and
  `jobs.store_in_time` when it stops, each with the measured answer time and the limit, and each probe's
  own `jobs.answered_late` and timeout (`jobs.poll_failed`) at debug. Reaps follow the same rule with their own probes; a reap answered
  too late leaves its runs to lapse and be reaped again. A call that throws does not change the pace.
  `callTimeoutMs`, which must be shorter than `leaseMs`, bounds how long the runner waits before it writes
  a settle or record again, and how long stop waits for its writes; it never decides whether an answer is
  used.
- **Clean up.** A run whose lease lapsed, or which was settled `interrupted`, is due for cleanup.
  `reapExpired` leases it to this runner for `leaseMs`, and the runner renews that reap with its other
  leases until the outcome is recorded. It goes to `cleanupReaped` with a context whose `signal` aborts
  when the reap is lost or when stop's grace period ends. When that returns true, the runner records it
  with `markCleaned` and the run is never reaped again. When it returns false or throws, the next try is
  persisted with `scheduleCleanup`: after the n-th failed call it is due
  `backoffDelay(cleanupBackoff, n, random)` later, and `null`, once `maxAttempts` calls have been made,
  abandons it. `maxAttempts` counts every cleanup call, the first included. The policy is checked when
  the runner starts. A `markCleaned` or `scheduleCleanup` that throws, or has not answered within
  `callTimeoutMs`, is logged as `jobs.record_cleanup_failed` (warn) and written again by the rules of a
  settle, for as long as the reap is held; the reap is renewed meanwhile. A record that no attempt got
  through is logged as `jobs.cleanup_unrecorded` (error). Every reaped run is logged as `jobs.reaped`
  (info) with the `attempt` and `cleanupAttempts` it came with, so the runs of a worker that crashed show
  up without debug logging.
- **Lost reaps.** A reap is lost by the same rules as a claimed run: the store leaves it out of a renewal
  answer, or the timer at the end of its last confirmed lease, measured from before the reap or renewal
  call, fires before a renewal is confirmed, whether renewals throw or hang. A record the store answers
  with false also means the reap is lost. The runner then logs `jobs.reap_lost` once, stops renewing the
  reap, aborts the cleanup's signal and writes nothing more for it; the run is left to the next reaper. While
  renewals succeed, no other worker can reap the run. When they fail, the reap is given up at the latest
  when the store can count it as lapsed (both clocks running at the same rate), so a second worker can
  start cleaning only after the first was told to stop. Telling is all the runner can do: a cleanup that
  ignores its signal, or takes time to wind down, keeps running and can overlap with the next worker's
  cleanup of the same run. The store's records stay correct either way, because only the worker that
  holds the reap can record an outcome. If this runner reaps a run again after losing its reap by renewal
  or deadline, however long ago, and nobody has recorded an outcome for the run since (its
  `cleanupAttempts` is what it was when the reap was lost), or while its earlier call still runs, it calls
  no cleanup: it logs `jobs.reaped_again` and records the lost reap as a failed call on the backoff.
  `cleanupAttempts` grows, so the abandon rule applies, a runner whose renewals fail cannot reap and lose
  one run without end, also when a cleanup that ignores its signal holds its only slot for longer than a
  lease, and until the backoff delay ends the run waits for whichever worker reaps it next. The earlier
  call's outcome is never recorded. A record this runner writes for the run, or a higher `cleanupAttempts`
  on the next reap, which means another worker recorded one, ends the count. The runner remembers at most
  1024 such runs; past that it forgets the one lost longest ago. A reap whose answer came too late to use
  never called a cleanup and is not counted. If the reaping
  process dies before it records an outcome, its reap lapses like any lease and the next poll of any
  runner reaps the run again, so a cleanup that succeeded but whose `markCleaned` never arrived runs
  again. Make `cleanupReaped` stop on its signal and safe to repeat.
- **Own runs.** A run the runner reaps while its own handler still runs is given up at once, and its
  cleanup waits until that handler returns; the reap is renewed meanwhile, and if it is lost, the cleanup
  is left to whoever reaps the run next.
- **Never claimed again.** `claim` takes only queued runs, and nothing in the seam puts a run back in the
  queue: a reaped or interrupted run ends cleaned or abandoned and is never handed to `handle` again. If its
  work should be retried, the app enqueues a new run, usually from `cleanupReaped`, carrying any retry
  count it needs in the payload. `attempt` counts claims of one run, so it stays 1 unless a store re-queues
  runs by means of its own.
- **Stop.** `stop(graceMs)` stops claiming at once, so the runs of a claim that answers after it are left
  to lapse, and waits for running handlers, settles and cleanups, up to `graceMs` on the clock. Then it aborts the rest and settles them `interrupted`, which hands them to
  cleanup. A cleanup call still running has its signal aborted and is recorded as a failed call on the
  backoff; a cleanup put off for a lost handler that has not returned is handed back due at once
  (`scheduleCleanup(worker, id, now)`, which counts as one recorded attempt). Either way the next reaper
  retries it, so a stop never orphans a run whose reap it still holds. It resolves when those writes, the
  settles and records in flight, and a reap in flight have answered or timed out, at most `callTimeoutMs` after the grace period
  ends, whatever the store does; a call it would make after that is not made. Nothing more is written: a
  handler or cleanup that returns later is ignored. Calling it again with a valid `graceMs` returns the
  same promise. A record that still could not be written by then is logged once as
  `jobs.record_cleanup_failed` and once as `jobs.cleanup_unrecorded`, and an `interrupted` settle as
  `jobs.settle_failed` and then `jobs.settle_unrecorded`; the lease or reap lapses and the run is reaped
  again.
- **Counts.** `running` is the number of claimed runs in hand: handlers that have not returned, lost runs
  included, and runs whose outcome is still being settled; at most `concurrency`. `cleaning` is the number of `cleanupReaped` calls
  running now, calls whose reap was lost included; at most `cleanupConcurrency`. Both read 0 once stop has
  resolved; a handler or cleanup that ignores its signal may still be running then.

Malformed options are bugs and throw an `InvariantError`: an empty worker name, a concurrency that is not a
whole number of at least 1, a `leaseMs` that is not positive or not below 2^48, a `renewEveryMs` or `callTimeoutMs` that is
not positive or not below `leaseMs`, a malformed backoff policy, a `pollMs` that is not positive and
finite, and a `cleanupConcurrency` that is not a whole number of at least 1. All are checked before the
runner starts a timer. A negative `graceMs` is a bug too, but `stop` reports it as a rejected promise, never
a synchronous throw, before and after a valid `stop` alike; a runner not yet stopped keeps running.

```ts
const runner = runLeases({
  store, worker: `worker-${instanceId}`, leaseMs: 30_000, renewEveryMs: 10_000, pollMs: 5_000,
  concurrency: 4, clock: systemClock(), random: systemRandom,
  wake: (fn) => listener.on("jobs", fn),
  handle: async (job, ctx) => {
    await work(job.payload, { signal: ctx.signal, stop: ctx.stopRequested });
    return { outcome: ctx.stopRequested() ? "stopped" : "completed" };
  },
  onLost: (job) => logger.warn("job.lost", { id: job.id }),
  cleanupReaped: (job, ctx) => removeLeftovers(job.id, { signal: ctx.signal }),
  cleanupBackoff: { baseMs: 1_000, maxMs: 300_000, jitter: "full", maxAttempts: 8 },
  logger,
});
// on shutdown
await runner.stop(10_000);
```

### Choosing the settings

- **Latency limit.** Claims and reaps must answer within `leaseMs` minus `renewEveryMs`, or their runs
  are not used. A shorter `renewEveryMs` widens the limit, at the price of more renew writes.
- **Pauses.** A store outage longer than about one lease loses every outcome in flight: the work ran,
  its outcome is not recorded, its lease lapses and cleanup follows. Make handlers and `cleanupReaped`
  idempotent.
- **Long leases.** A crashed worker's runs wait a full lease, plus up to one poll, before cleanup starts.
- **A small `callTimeoutMs` under latency.** A settle or record still unanswered after `callTimeoutMs`
  is written again, so with calls slower than that every write is made twice, and each run holds its
  handler slot until an answer comes.
- **Cold connections.** The first claim pays for opening a connection, which costs several round trips.
  Warm the pool, for example with one query per connection you expect to use, before starting the runner.

With `leaseMs` 30 000, `renewEveryMs` 10 000 and `pollMs` 5 000, store calls must answer within 20 s;
`renewEveryMs` 5 000 widens that to 25 s and doubles the renew writes. A database that pauses for more
than about 30 s loses the outcomes in flight, and a crashed worker's runs are cleaned up 30 to 35 s after
their last renewal. `callTimeoutMs` defaults to 10 s: at 12 s per call, every settle is written twice. At
25 s per call, the runner probes after waits of 5, 10, 20 and then 30 s, and each probe sends at most one
run to cleanup until the store is fast enough again.

### Log events

Every event goes to the `logger` option; the runner's carry `worker` from a child logger.

| Event | Level | Fields | When |
|---|---|---|---|
| `jobs.tick` | debug | `fired` | a ticker pass resolved |
| `jobs.tick_skipped` | debug | | a pass fell due while the last one still ran |
| `jobs.tick_failed` | error | `err` | `tick` threw; no beat follows |
| `jobs.beat_failed` | error | `err` | `beat` threw |
| `jobs.settled` | debug | `id`, `outcome` | a handler's outcome was stored, also when its answer came late; once per run |
| `jobs.job_failed` | error | `id`, `err` | a handler threw; the run settles `failed` |
| `jobs.settle_failed` | warn | `id`, `err` | a `settle` attempt threw or was unanswered within `callTimeoutMs`; made again while the lease holds |
| `jobs.settle_unconfirmed` | warn | `id` | the lease ended with a settle still unanswered; its answer decides between `jobs.settled` and lost |
| `jobs.settle_unrecorded` | error | `id`, `outcome`, `written` (`refused`, `failed`, `unknown`) | stop resolved without a settle recorded: an `interrupted` one, or a handler's outcome still unconfirmed; `unknown` means an attempt was unanswered and may have taken effect |
| `jobs.lease_lost` | warn; error for `settle` | `id`, `why` (`renew`, `deadline`, `settle`, `reaped`) | a claimed run was given up; `settle`: the handler ran and no settle attempt recorded its outcome |
| `jobs.on_lost_failed` | error | `id`, `err` | `onLost` threw |
| `jobs.renew_failed` | error; warn when unanswered | `held`, `ids`, `err` | `renew` threw, or was unanswered at the next tick, whose answer still counts if it comes; `held` leases were at risk, the first 20 named in `ids` |
| `jobs.poll_failed` | error; debug for a probe's timeout | `step` (`reap`, `claim`), `err` | `reapExpired` or `claim` threw, or was unanswered for `leaseMs` |
| `jobs.answered_late` | warn; debug while probing | `step` (`reap`, `claim`), `ms`, `used`, `lapsed` | a reap or claim took longer than `callTimeoutMs` or answered with too little lease left; `lapsed` runs are left to lapse |
| `jobs.store_too_slow` | warn | `step` (`reap`, `claim`), `ms`, `limitMs` | a reap or claim answered too late to use, or not within `leaseMs`; the next ones are probes for one run |
| `jobs.store_in_time` | warn | `step` (`reap`, `claim`), `ms`, `limitMs` | a probe answered in time; asking returns to full |
| `jobs.claimed_after_stop` | warn | `id` | a claim in flight answered after stop was called; the lease lapses |
| `jobs.reaped` | info | `id`, `attempt`, `cleanupAttempts` | a run due for cleanup was reaped: its lease lapsed, it was interrupted, or its retry came due |
| `jobs.cleaned` | debug | `id` | a cleanup succeeded and `markCleaned` stored it |
| `jobs.cleanup_threw` | warn | `id`, `err` | `cleanupReaped` threw; counted as a failed call |
| `jobs.cleanup_failed` | warn | `id`, `failedCalls`, `retryInMs` | a failed cleanup was rescheduled |
| `jobs.cleanup_abandoned` | error | `id`, `failedCalls` | the backoff is spent; the cleanup is abandoned |
| `jobs.cleanup_handed_back` | warn | `id` | stop handed back a cleanup it never called, due at once |
| `jobs.record_cleanup_failed` | warn | `id`, `record` (`cleaned`, `schedule`), `err` | a record attempt threw or was unanswered within `callTimeoutMs`; written again while the reap holds |
| `jobs.reap_lost` | warn | `id`, `why` (`renew`, `deadline`, `record`) | a reap was given up and its cleanup's signal aborted |
| `jobs.reaped_again` | warn | `id` | reaped again after its reap was lost here with nothing recorded since; recorded as a failed call |
| `jobs.cleanup_unrecorded` | error | `id`, `record` (`cleaned`, `schedule`) | no attempt of a record got through, or stop ended with one unanswered |
| `jobs.stopped` | info | `interrupted` | stop finished |

## Seams

- **LeaseStore**, owned here; `keel.seams` is `["lease-store"]`. A store holds each run in one of these
  states: queued; claimed by a worker until `leaseUntil`; due for cleanup (its lease lapsed, it was settled
  `interrupted`, or its scheduled cleanup time came); reaped by a worker until `leaseUntil`; and the final
  states settled, cleaned and abandoned. "Held" means claimed or reaped by the asking worker with
  `leaseUntil` still ahead. `renew` extends held runs of both kinds; `settle` acts only on a held claimed
  run; `scheduleCleanup` and `markCleaned` act only on a held reaped run, and return false otherwise. A
  call on a run whose lease lapsed returns false and writes nothing even when nobody has claimed or reaped
  the run since: a settle after the worker's own claim lapsed, a record after the reaper's own reap
  lapsed. `renew` never shortens a lease: it sets the end to the later of the current one and `leaseMs`
  from now, so a renew delayed on its way cannot move a lease back.
  `claim` adds 1 to `attempt`, never hands one run to two claimers and owns fairness across `tenant` and any
  caps. `settle` with `interrupted` makes the run due for cleanup at once. `reapExpired` leases due runs to
  the reaper, never one run to two reapers, and hands a run out again only once that reap lapsed.
  `scheduleCleanup` records a failed cleanup, adding 1 to `cleanupAttempts`, and makes the run due again at
  `nextAt`; `null` abandons it. `markCleaned` records a successful cleanup. No call puts a run back in the
  queue.

  Take the time inside the store, from the database's clock as the call is applied, not from a value
  computed before a call that can be delayed on its way: a stale time can move a lease back or let a
  holder whose lease lapsed still write. Every call must settle, with an answer or an error; see Store
  calls and Settle above for how the runner waits. A call that takes effect after the runner stopped
  waiting is safe, because the rules above stop a worker that no longer holds a run from writing.

  Give database calls a statement timeout below `callTimeoutMs`. It bounds how long one statement runs on
  the server, waiting for locks included, and a statement it cancels has written nothing, so the runner's
  next attempt is the only one in flight. It does not bound the time spent waiting for a free connection
  in the pool, sending the call, or receiving the answer: a call can take effect and still answer late.
  Keep the pool wait short by size, not by a timeout: give the pool enough connections for the handlers'
  own queries plus the runner's calls, one claim, one reap, one renewal and the settles and records in
  flight. Do not bound opening a connection below what the slowest link needs. In node-postgres (`pg`)
  one setting, `connectionTimeoutMillis`, bounds both the wait for a pooled connection and opening a new
  one; set below `callTimeoutMs` on a slow link, every new connection fails and nothing is handled. Leave
  it unset or well above the time a connection takes to open.

  Clocks. Leases are kept by both sides: the store's `leaseUntil` is on its own clock, and the runner
  gives a run up by its own clock, from before the call that granted or renewed the lease, so a constant
  skew between the two does not matter there; only the clocks' rates must agree. `nextAt` in
  `scheduleCleanup` is computed on the runner's clock (now plus the backoff delay) and compared with the
  store's: a runner ahead of the store by s ms delays each retry by s, and one behind brings it forward,
  down to due at once. Keep the hosts' clocks synchronised.

  keel ships no database store, only the in-memory fake: an app writes its own `LeaseStore` and checks it
  with the contract below. Make the store generic over the payload, as `memoryLeaseStore<P>` is, so
  `runLeases<P>` hands `handle` a typed `job.payload`; a store fixed to `Json` leaves the handler to parse
  or cast it.
- **tick and beat**: the app's schedule source and its idempotent insert, and its heartbeat.
- **wake**: a hint that work arrived, such as a database listener channel or an in-process callback.
- **Clock** and **Random** from base, and `logger?: Logger` from log.

```ts
// @keel-kit/jobs/testing
interface LeaseStoreSubject { store: LeaseStore; enqueue(payload: Json, tenant?: string): string | Promise<string>;
  requestStop(id: string): void | Promise<void>; now(): number; pass(ms: number): Promise<void> }
const leaseStoreContract: Contract<LeaseStoreSubject>;
function describeLeaseStoreConformance(make: () => LeaseStoreSubject | Promise<LeaseStoreSubject>,
  api: TestApi, o?: RunOptions): void;   // RunOptions from @keel-kit/contract-kit: { label?, skip?, timeoutMs? }

// @keel-kit/jobs/testing/lease-store
interface MemoryLeaseStore<P = Json> extends LeaseStore<P> { enqueue(p: P, tenant?: string): string; requestStop(id: string): void }
function memoryLeaseStore<P = Json>(o: { clock: Pick<Clock, "now"> }): MemoryLeaseStore<P>;
```

A store implementation runs the contract with an empty store per case, its enqueue and stop request, and a
way to read and move the time the store sees. `now()` returns the time the store's calls take as now, and
`pass(ms)` moves it on by exactly `ms` and resolves once every later call sees the new time. A store that
reads the database's clock takes the expression for now as an option, the database clock by default, and
under the contract reads it from something `pass` can change: for example a one-row table per case that
`pass` updates. The suite is titled `lease-store`; `o.label` is appended to the title, so give it when one
test run checks more than one store. With a store on an injected clock:

```ts
import { fakeClock } from "@keel-kit/base/testing/clock";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { describeLeaseStoreConformance } from "@keel-kit/jobs/testing";

describeLeaseStoreConformance(() => {
  const clock = fakeClock();
  const store = myLeaseStore({ clock });
  return { store, enqueue: (p, t) => store.enqueue(p, t), requestStop: (id) => store.requestStop(id),
    now: () => clock.now(), pass: (ms) => clock.advance(ms) };
}, vitestApi, { label: "my-lease-store" });
```

With a database store whose now comes from SQL, each case gets its own table and a one-row clock table:

```ts
describeLeaseStoreConformance(async () => {
  const { table, clockTable } = await freshTables();          // empty, per case
  let now = 1_000;
  await pool.query(`insert into ${clockTable} values ($1)`, [now]);
  const store = pgLeaseStore({ pool, table, nowSql: `(select now from ${clockTable})` });
  return { store, enqueue: (p, t) => store.enqueue(p, t), requestStop: (id) => store.requestStop(id),
    now: () => now,
    pass: async (ms) => { now += ms; await pool.query(`update ${clockTable} set now = $1`, [now]); } };
}, vitestApi, { label: "pg-lease-store" });
```

`memoryLeaseStore` is the fake: claims go in enqueue order, with no tenant fairness and no caps. Use it with
base's `fakeClock` to test code built on `runLeases`.

## Testing

- `test/lease-store.contract.test.ts` runs `leaseStoreContract` against `memoryLeaseStore`: 12 concurrent
  claimers released by one barrier never share an id; a claim adds 1 to `attempt` and carries payload, tenant
  and lease; a claim takes at most its limit; a claim never takes a run due for cleanup, whether settled
  `interrupted`, rescheduled or lapsed; renew answers only for runs still held, extends them and
  reports a stop request; a renew never shortens a lease; a settle after the worker's own claim lapsed,
  and a `markCleaned` or `scheduleCleanup` after the reaper's own reap lapsed, return false and write
  nothing, although nobody took the run since; a lapsed lease is reaped once, and the old worker's settle and renew fail; the
  holder settles once and a settled run is never reaped; an `interrupted` settle is due for cleanup at once;
  a reap leases the run to the reaper, renew extends it, settle refuses it and only the reaper records;
  8 concurrent reapers on a barrier never share a run; a reap whose outcome is never recorded is reaped
  again once it lapses, and the late reaper's records return false; a cleaned run is never reaped again;
  a reap takes at most its limit; scheduleCleanup hides a run until `nextAt` and `null` abandons it.
- `test/runner.test.ts`, on base's fake clock and the memory store: a lost lease aborts the signal, calls
  `onLost` and settles nothing; a run whose renewals fail is given up at the exact millisecond its lease
  lapses, and the runner's own reap cleans it up only after its handler returns; stop hands such a put-off
  cleanup back; a settle that throws is tried again for `leaseMs` and then counts as lost; a settle
  refused while a table is locked is retried, with the run renewed past its first lease, until it goes
  through; a settle that took effect but answers after the lease is never reported as lost; a stop
  request reaches the handler; a throwing handler
  settles `failed`; the concurrency limit holds and finished runs make room at once; `wake` polls at once;
  stop waits out the grace period, then aborts and settles `interrupted`, and ends early when the last run
  settles; failed cleanups follow the backoff, with each `scheduleCleanup` write checked, the last one
  `null`; a cleanup still running when the grace period ends has its signal aborted, is recorded, and
  nothing is written after stop;
  a failed cleanup record is written again `pollMs` later; a successful cleanup is recorded with
  `markCleaned` and never reaped again; a run whose reaper died before recording is cleaned once that reap
  lapses; a reap is renewed while its cleanup runs, so a second runner never cleans it too; a reap whose
  renewals throw, and one whose renewals hang, is given up at the exact millisecond its lease ends, with
  its cleanup's signal aborted, `jobs.reap_lost` (`why: "deadline"`) logged once and nothing recorded when
  the cleanup returns later; a second runner starts cleaning only after the first runner's cleanup was told
  to stop, and the first writes nothing for its lost reap; a negative `graceMs` rejects stop's promise
  instead of throwing, before and after a valid stop; stop resolves exactly `callTimeoutMs` after its grace
  period when a `scheduleCleanup` or a `settle` never answers, and logs `jobs.cleanup_unrecorded` or
  `jobs.settle_failed`, and a record that hangs then is logged once; one renewal that never answers
  counts as failed at the next tick, which renews again, so the run is kept, and renewals that all answer
  after the next tick still keep it; a claim that never answers is waited for one lease, with no other
  claim meanwhile; a claim or reap that answers late is used while its lease has
  more than `renewEveryMs` left, with one in flight at a time, and one with less is never handled and left
  to lapse; while claims answer too late the runner probes with one run after waits that double from
  `pollMs` to `leaseMs`, logs `jobs.store_too_slow` once, and claims in full at once after a probe
  answers in time, logging `jobs.store_in_time` once; reaps are paced the same way; the first claim asks
  for one run and the rest follow at once; a claim that never answers is followed by a probe one
  `pollMs` later; a run whose retried settle is refused after the first attempt took effect is logged
  as settled once; failed settle and record attempts and an unconfirmed settle log at warn, a lost
  outcome at error, and a settle stop ends without, `interrupted` or unconfirmed, as
  `jobs.settle_unrecorded` at error; only the timeout that finds the store too slow logs
  `jobs.poll_failed` at error; `jobs.renew_failed` names at most 20 runs at risk, at warn when unanswered; each reaped run is
  logged at info; the runner claims beside a slow cleanup, and `running` and `cleaning` count each; at most
  `cleanupConcurrency` cleanups run, and stuck ones never keep handlers from claiming; a run whose reap is
  lost to failing renewals and reaped again here is recorded as a failed call each time, whether its
  cleanup returns when told, ignores its signal, or holds the only slot for longer than a lease, and is
  abandoned after `maxAttempts`; malformed options, `pollMs`, `cleanupConcurrency` and a `callTimeoutMs`
  not below `leaseMs` included, throw `InvariantError` before any timer starts; a handler cannot return
  `interrupted` (a `@ts-expect-error` checked by the typecheck).
- `test/ticker.test.ts`: the cadence and the clock's time, a slow pass skipped and joined by `runNow`, the beat
  only after a completed pass, `runNow` with a failed beat, and stop.
- `test/slots.test.ts`: the lookback edges to the millisecond, `enabledAt` on and one past the slot, the
  schedule's zone, an invalid cron and a fixed-offset zone reported while the rest still run, and a
  non-finite `nowMs` or negative lookback thrown even when no schedule reaches cron.

## Lessons

- A scheduler's slot is a durable, idempotent row, keyed `<name>@<instant>`. Any number of ticks or
  processes can see the slot; one insert wins.
- A tick looks back over a short window, so a late tick still finds its slot, and downtime longer than the
  window drops slots instead of replaying a backlog.
- A schedule enabled after a slot must not fire that slot: compare the slot with the time it was enabled.
- Proof of life is separate from the tick and runs only after a completed pass. A heartbeat written by a timer
  alone says nothing about whether work is being done.
- A schedule stored by users can be malformed. Report it beside the due slots instead of throwing, so one
  bad row does not stop every other schedule.
- Keep cron, slots and the general periodic work apart: the ticker fires cron slots only, and the lease
  runner is not a ticker.
- Cleanup after a crashed worker is a persisted schedule, not an in-process wait: the next try survives a
  restart. The runner computes the delay, so the policy lives in one place, and `maxAttempts` counts every
  call, the first included.
- A worker whose renewals fail must give its work up before its lease can lapse on the store; otherwise
  two workers run the same job. It tracks the lease deadline on its own clock from before each claim, reap
  and renewal call, and a timer at that deadline gives the run up and aborts its signal; a check on the
  renewal cadence alone lands too late. Reaps follow the same rule as claimed runs. A signal only asks:
  work that ignores it can still overlap with the next worker's, so the store, not the worker, decides who
  records an outcome.
- A worker never cleans up after a run its own handler is still working on; the cleanup waits for the
  handler to return.
- Every reaped run ends with a recorded outcome: cleaned, rescheduled or abandoned. A reap is itself a
  lease, renewed while the cleanup runs, so a reaper that dies leaves the run to be reaped again, and no
  second worker reaps the run while the reaper's renewals succeed. A cleanup cut short by shutdown is
  recorded as a failed call, and a record whose write failed is tried again, before the worker lets go.
- Shutdown has a deadline. At the end of the grace period, running handlers and cleanups have their
  signals aborted and are handed back, handlers as interrupted, and nothing is written after stop resolves.
  The writes stop makes have a deadline too: a store call that never answers would otherwise hold
  shutdown until the network heals.
- Every wait on an outside call has a bound, and a loop never waits on one call for good: a renewal that
  hangs counts as failed at the next tick, a hung claim fails after a lease, a hung record is written
  again, and cleanups run
  beside claiming in slots of their own. One stuck call stalls neither renewal, the poll nor the handlers.
- A reap lost because the reaper's renewals fail must still count. Counted as a failed cleanup call when
  the same worker reaps the run again, it moves the run along the backoff to its abandon point instead of
  looping with `cleanupAttempts` stuck at 0. The count must not hang on a time window: a cleanup that
  holds its slot longer than the window lets the loop through.
- A timeout on a store call bounds the wait, not the answer's worth. A claim that answers late still
  holds a lease measured from before the call; dropping it sends every run of a slow database to
  cleanup. A write that timed out may have taken effect: write it again, but let any attempt that answers
  true decide, and keep one claim in flight so slow answers cannot pile up.
- Above the latency limit no claim is usable, and a runner that keeps claiming in full sends a whole
  claim to cleanup on every round trip. Probe with one run on a growing backoff until an answer comes in
  time, and log the change of state, not each probe. A cold connection is the same case at start, so
  the first claim is a probe too.
