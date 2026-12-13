# @keel-kit/lifecycle

## Purpose

The health and readiness contract and an ordered shutdown for a server: components report their status, periodic tasks run on base's cadence, and a signal drains requests, stops tasks and runs shutdown hooks within a deadline. `./build` holds the build identity shared by the health route and the web shell, `./hono` the health routes, `./node` the process binding and the server.

## Install

```sh
pnpm add @keel-kit/lifecycle
```

Peers: `@keel-kit/base`, `@keel-kit/result`, `@keel-kit/env`, `@keel-kit/log` and `zod`; `hono` for `./hono` and `@hono/node-server` for `./node` only; `@keel-kit/contract-kit` for `./testing` only.

Pin exact versions in applications. Available once keel's packages are published.

## API

| Entry | Platform | What it holds |
|---|---|---|
| `@keel-kit/lifecycle` | neutral | Health and readiness statuses, Component, HealthReport, shutdown phases, PeriodicTask, ProcessSurface, ShutdownFailures, createLifecycle |
| `@keel-kit/lifecycle/build` | neutral | BuildInfo, buildInfo, BUILD_META_NAME, buildMetaTag |
| `@keel-kit/lifecycle/hono` | neutral | healthRoutes |
| `@keel-kit/lifecycle/node` | node | processSurface, serve |
| `@keel-kit/lifecycle/testing` | neutral | lifecycleContract, processContract and their describe functions |
| `@keel-kit/lifecycle/testing/process` | neutral | fakeProcess |

The full surface is in the package's section of the domain design document; it lands here as the package is built.

## Seams

- **ProcessSurface** (`process`): signals and exit. `processSurface()` in `./node` is the real one; `fakeProcess` is at `./testing/process`.
- Clock, components and periodic tasks are passed in.

## Testing

`lifecycleContract` runs with fakeProcess and base's fake clock over the shutdown phases, the deadline and health reporting. `processContract` holds fakeProcess and the real process surface to one set of cases.

## Lessons

- A shutdown without a deadline can hang a deploy; every phase is bounded.
