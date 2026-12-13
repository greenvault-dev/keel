# @keel-kit/lifecycle

## Purpose

The health and readiness contract and an ordered shutdown for a server. Components report not_configured,
ok or failed; liveness and readiness are split; a signal drains readiness, stops the periodic tasks and runs
five shutdown phases under a deadline. `PeriodicTask` is defined here once, and `Lifecycle.every` registers
it on base's `every`. `./build` holds the build identity shared by `/health` and the web shell, `./hono` the
health routes, `./node` the real process surface and an HTTP server bound to the phases. lifecycle handles
only the server's own signals and drain; it starts no child processes.

## Install

```sh
pnpm add @keel-kit/lifecycle @keel-kit/base @keel-kit/result @keel-kit/env @keel-kit/log zod
pnpm add hono                                # only for @keel-kit/lifecycle/hono
pnpm add @hono/node-server                   # only for @keel-kit/lifecycle/node
pnpm add -D @keel-kit/contract-kit           # only for @keel-kit/lifecycle/testing
```

Peers: `@keel-kit/base`, `@keel-kit/result`, `@keel-kit/env`, `@keel-kit/log` and `zod`; `hono` for
`./hono` only and `@hono/node-server` for `./node` only (both optional); `@keel-kit/contract-kit` for
`./testing` only. npm and pnpm install required peers but never optional ones, so add `hono` and
`@hono/node-server` yourself when you use those entries.

Pin exact versions in applications. Available once keel's packages are published.

## API

| Entry | Platform | What it holds |
|---|---|---|
| `@keel-kit/lifecycle` | neutral | `createLifecycle(o: LifecycleOptions)`, `Lifecycle`, `LifecycleOptions`, `DEFAULT_DRAIN_DELAY_MS`, `DEFAULT_DEADLINE_MS`, `DEFAULT_STATUS_TIMEOUT_MS`; `Component`, `ComponentReport`, `COMPONENT_STATUSES` (`ComponentStatus`, `ComponentStatusSchema`), `HEALTH_STATUSES` (`HealthStatus`, `HealthStatusSchema`), `HealthReport`, `healthReportSchema`, `isReady`, `healthResponse`; `SHUTDOWN_PHASES` (`ShutdownPhase`, `ShutdownPhaseSchema`), `SHUTDOWN_SIGNALS` (`ShutdownSignal`), `ShutdownFailures` (`ShutdownFailure`), `PeriodicTask`, `ProcessSurface` |
| `@keel-kit/lifecycle/build` | neutral, browser-safe | `BuildInfo`, `buildInfo(env, mode, names?)`, `BuildVarNames`, `DEFAULT_BUILD_VARS`, `BUILD_FIELDS` (`BuildField`), `UNKNOWN_BUILD_VALUE`, `BuildFailures` (`BuildUnknown`), `BUILD_META_NAME`, `buildMetaTag` |
| `@keel-kit/lifecycle/hono` | neutral | `healthRoutes(l, paths?: HealthPaths)`, `HealthPaths`, `DEFAULT_HEALTH_PATHS` |
| `@keel-kit/lifecycle/node` | node | `processSurface()`, `serve(o: ServeOptions)`, `ServeOptions`, `DEFAULT_CLOSE_GRACE_MS` |
| `@keel-kit/lifecycle/testing` | neutral | `lifecycleContract`, `describeLifecycleConformance(make, api, o?)`, `LifecycleFactory`; `processContract`, `describeProcessConformance(make, api, o?)`, `ProcessHarness`, `ProcessScenario`, `ProcessOutcome`, `armScenario`, `fakeProcessHarness` |
| `@keel-kit/lifecycle/testing/process` | neutral | `fakeProcess()`, `FakeProcess`, `ProcessEnd` |

```ts
createLifecycle(o: { build: BuildInfo; clock: Clock; logger?: Logger; drainDelayMs?: number; deadlineMs?: number; statusTimeoutMs?: number }): Lifecycle; // lifecycle.deadlineMs reads it back
serve(o: { fetch; port: number; host: string; lifecycle: Lifecycle; closeGraceMs?: number; clock?: Clock; logger?: Logger }): Promise<{ port: number }>;
healthRoutes(l: Lifecycle, paths?: { liveness?: string; readiness?: string; health?: string }): Hono; // /healthz, /readyz, /health
```

```ts
const lifecycle = createLifecycle({ build, clock: systemClock(), logger, drainDelayMs: 5_000, deadlineMs: 10_000 });
lifecycle.register({ name: "db", gatesReadiness: true, status: async () => ((await ping()) ? "ok" : "failed") });
lifecycle.every({ name: "prune", intervalMs: 60_000, run: (signal) => prune({ signal }) });
lifecycle.onShutdown("close-resources", "db", () => pool.end());
app.route("/", healthRoutes(lifecycle));
await serve({ fetch: app.fetch, port: 8080, host: "0.0.0.0", lifecycle });
lifecycle.installSignalHandlers(processSurface());
```

### Health

- A report's status is `draining` once shutdown has begun, else `degraded` when any component failed, else `ok`.
- Ready means not draining and no component with `gatesReadiness` failed. `readiness()` and `/health` answer
  200 while ready and 503 otherwise; a failed component that does not gate readiness is reported and stays
  200. not_configured counts as healthy. `liveness()` is always 200.
- A `status()` that throws, answers outside `COMPONENT_STATUSES` or takes longer than `statusTimeoutMs`
  (default 2 s) counts as failed. A component turning failed is logged at warn (`lifecycle.component_failed`,
  `component_timeout`, `component_invalid_status`, or `component_reported_failed` when `status()` answered
  `failed`), each further failed probe at debug, and its recovery at info (`lifecycle.component_recovered`). A `detail()` is reported as JSON carries it; one that throws, answers a
  promise or anything but a plain object, or cannot be written as JSON (a BigInt, a cycle) is left out and
  logged, and the rest of the report is unchanged.
- `healthReportSchema` reads the wire shape and drops fields it does not know, so a client keeps reading the
  reports of a newer server.
- Answers are JSON with `Cache-Control: no-store`.

### Shutdown

1. `shutdown(reason)` turns readiness to 503 at once and waits `drainDelayMs` on the clock. Periodic tasks keep
   running through the delay.
2. The five phases run in order under `deadlineMs`: `unready`, `stop-accepting`, `close-connections`, `flush`,
   `close-resources`. The deadline starts after the drain delay, so the orchestrator's grace period must exceed
   `drainDelayMs + deadlineMs`.
3. `unready` first stops every periodic task: its timer is cancelled, its signal aborted, and a run in flight
   is awaited. Then the phase's hooks run. A run that ignores its `AbortSignal` therefore holds `unready` until
   the deadline, and no later phase runs: the listener stays open and no flush hook runs. Pass the signal to
   the work the task does, or bound the run yourself; `lifecycle.deadline_exceeded` names the runs still going
   in `tasksRunning`.
4. The hooks of one phase start together and the phase ends when all have settled. A hook that throws or
   rejects is logged and named in `hooks_failed`; later phases still run.
5. At the deadline the outcome is `deadline_exceeded` with the phase that was running, and no later phase starts.
6. Every call to `shutdown` returns the one outcome. A hook added during the drain delay, or before its own
   phase begins, still runs; `onShutdown` returns false, logs `lifecycle.hook_too_late` and never runs the hook
   once its phase has begun or the deadline has passed. A task registered during the drain delay runs until the
   stop; one registered after it never runs. A run of a task cancelled through its own `Cancel` is awaited in
   `unready` like the others.

`installSignalHandlers(p)` shuts down on the first SIGTERM or SIGINT and exits 0 on success, 1 on any failure
(a failed hook included) or at the deadline. Later signals of either kind are logged and ignored: each handler
registers itself again when it runs, so a repeated signal never reaches the platform default mid-shutdown,
and only the exit or the deadline ends the process. A periodic task whose run ignores its `AbortSignal` makes
the signal exit 1 at the deadline with every phase after `unready` skipped (Shutdown, point 3): a buffer the
task fills and a `flush` hook drains, such as a digest sent on a timer and once more at shutdown, is lost.
The `deadline_exceeded` message and the `lifecycle.deadline_exceeded` log name those runs.

```ts
// The periodic send and the final send share one flush; the run passes its signal on.
lifecycle.every({ name: "digest", intervalMs: 60_000, run: (signal) => digest.flush({ signal }) });
lifecycle.onShutdown("flush", "digest", () => digest.flush({ signal: AbortSignal.timeout(2_000) }));
```

### Build identity

`buildInfo(env, mode, names?)` reads `BUILD_COMMIT`, `BUILD_VERSION` and `BUILD_TIME` unless the app names
other variables. Values are trimmed. In production an unset, empty or `unknown` commit or version is
`build_unknown` naming every such field (`unknown` is matched in any case); elsewhere it reads `unknown`. A mode outside `RUNTIME_MODES` (`"staging"` from plain JavaScript) throws an invariant error
instead of reading as non-production. `buildMetaTag` writes
`<meta name="build-commit" content="…">` with the commit HTML-escaped, the same string `/health` reports.

### Server

`serve` listens through `@hono/node-server` and resolves `{ port }` once listening (port 0 picks a free one).
A listen error rejects and registers nothing. In `stop-accepting` it closes the listener and the idle
keep-alive connections, and a response whose headers are still unsent goes out with `Connection: close`. In
`close-connections` it closes each connection a finishing response leaves idle (on the next turn of the event
loop), waits up to `closeGraceMs` (default 5 s, on the `clock` option) for the requests in flight, then closes
every connection left, streams included. The grace runs inside the lifecycle's `deadlineMs` (read back as
`lifecycle.deadlineMs`): by default it is 5 s, or half of `deadlineMs` when that is shorter. A `closeGraceMs`
at or above `deadlineMs` cannot finish before the deadline whenever a request outlives it, so `serve` logs
`lifecycle.close_grace_exceeds_deadline` at warn and keeps the value. When the lifecycle is already past `close-connections` as `serve`
finishes listening, `onShutdown` refuses its hooks, so `serve` closes the server at once and rejects. A
server error after listening, such as an accept failure, is logged as `lifecycle.server_error` instead of
ending the process.

## Seams

- **ProcessSurface** (`process`): `once(sig, fn)` and `exit(code)`. `processSurface()` in `./node` is the real
  one; `fakeProcess()` at `./testing/process` lets a test deliver signals and records exits.
- Clock: drain delay, deadline, status timeout and task cadence all run on it, so base's `fakeClock` drives
  every test. `serve` takes its own clock for the close grace only (default: the system clock, unref'd).
- Components, periodic tasks and shutdown hooks are registered by the app and by keel packages.

## Testing

```ts
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { createLifecycle } from "@keel-kit/lifecycle";
import { describeLifecycleConformance, describeProcessConformance, fakeProcessHarness } from "@keel-kit/lifecycle/testing";

describeLifecycleConformance(() => createLifecycle, vitestApi);
describeProcessConformance(() => fakeProcessHarness, vitestApi);
```

- `lifecycleContract` (contract id `lifecycle`) takes a factory with `createLifecycle`'s signature and drives it
  with fakeProcess and base's fake clock: phase order after the drain delay, a deadline that starts after it,
  the hooks of one phase starting together, readiness 503 before stop-accepting, a failing hook not stopping
  later phases, the deadline exiting 1 and starting no later phase, a failed hook on a signal exiting 1, a
  clean signal exiting 0, one shutdown per signal and per call with repeated signals ignored, hooks and tasks
  registered during the drain delay still running, hooks refused past the deadline, periodic tasks stopping
  first (a cancelled task's run in flight included), never running after the stop and never overlapping, task
  errors logged, the 200/503 rules for not_configured, failed, gating and non-gating components, and details
  that throw, are async or cannot be written as JSON left out.
- `processContract` (contract id `process`) runs scenarios through a `ProcessHarness`: the harness arms a fresh
  process with `armScenario`, delivers signals and reports which handlers ran and how the process ended. The
  package runs it against fakeProcess in-process and against `processSurface()` in a child Node process.
- `./node` is tested on a real server on `127.0.0.1:0`.

## Lessons

- A shutdown without a deadline can hang a deploy: the phases are bounded, and the deadline ends the process.
- Readiness turns 503 before anything closes, and the router needs time to notice; the drain delay sits
  before the phases and outside the deadline.
- `http.Server.close()` closes the connections idle at that moment, but a keep-alive connection that goes
  idle afterwards, when its last response finishes, stays open until the client closes it. Measured on
  Node 26.9: a request in flight across `close()` held the server open until the deadline. The server
  therefore marks unsent responses `Connection: close` and closes each connection a finishing response leaves
  idle.
- base's `every` passes no signal and does not wait for a running tick, and without `onError` it rethrows a
  tick's error as an uncaught exception. `Lifecycle.every` adds an AbortController per task, tracks the run
  in flight, and always logs errors as `lifecycle.task_failed`.
- A signal handler that runs once leaves a repeat of the same signal to the platform default, which ends the
  process mid-flush. `installSignalHandlers` registers each handler again as it runs, so the deadline stays
  the only bound.
- A component's `detail()` is written as JSON later, when `/health` answers: a value JSON cannot write (a
  BigInt) took the whole endpoint to 500. The detail is round-tripped through JSON while the report is built.
- `drainDelayMs` (5 s), `deadlineMs` (10 s), `statusTimeoutMs` (2 s) and `closeGraceMs` (5 s, at most half
  of `deadlineMs`) are estimates
  until the drain timing is measured behind a real load balancer. On Node 26.9, SIGTERM to exit took a
  median 4.6 ms (15 runs, no drain delay, one idle keep-alive client), and a hanging hook under a 200 ms
  deadline exited 1 after a median 206 ms.
