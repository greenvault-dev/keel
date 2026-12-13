# @keel-kit/proc

## Purpose

The one owner of process ownership. It starts child processes in their own process group and guarantees they stop: claims on processes, resources, locks and directories are recorded, torn down on stop, on the owner's death, on an idle TTL or after the owning CLI was killed, and resources that another session still holds or that were adopted are never stopped. It also holds bounded command runs, device leases and the services of a launch file.

## Install

```sh
pnpm add @keel-kit/proc
```

Peers: `@keel-kit/base`, `@keel-kit/result`, `@keel-kit/log`, `@keel-kit/drive`, `@keel-kit/file-lock`, `@keel-kit/file-store` and `zod`; `@keel-kit/contract-kit` for `./testing` only.

Pin exact versions in applications. Available once keel's packages are published.

## API

| Entry | Platform | What it holds |
|---|---|---|
| `@keel-kit/proc` | node | Proc, parsePs, findOwnerPid, Exec, spawnGroup, killGroup, runBounded, boundedExec, Claim, OwnedRecord, Stopper, createStopperRegistry, teardownPlan, executePlan, findOrphans, watchdogVerdict, inProcessOwner, ProcFailures |
| `@keel-kit/proc/supervisor` | node | Supervisor: the detached owner of a session's claims |
| `@keel-kit/proc/lease` | node | claimLease, currentLease, releaseLease: exclusive per-device leases |
| `@keel-kit/proc/service` | node | readLaunchConfig, startService, freePort |
| `@keel-kit/proc/testing` | node | execContract, stopperContract and their describe functions |
| `@keel-kit/proc/testing/exec` | node | fakeExec |
| `@keel-kit/proc/testing/stopper` | node | fakeStopper |
| `@keel-kit/proc/testing/teardown` | node | recordingTeardownDeps |

The full surface is in the package's section of the domain design document; it lands here as the package is built.

## Seams

- **Exec** (`exec`): runs a command to completion. `boundedExec` is the real one; `fakeExec` at `./testing/exec` answers from fixtures.
- **Stopper** (`stopper`): stops one resource of a type. Each device package registers one per resource type; `fakeStopper` is at `./testing/stopper`.
- TeardownDeps, the process-table supplier, Clock and Logger are passed in; `stateDir` is an argument.

## Testing

Table tests cover teardownPlan, findOrphans, watchdogVerdict and findOwnerPid over ps and holder fixtures. Real child processes cover group spawn with extra file descriptors, group kill with escalation, bounded runs, the supervisor's lifecycle and leases.

## Lessons

- Ownership is proven by port and token, never by a process name match.
- An unreadable state file means wait, not tear down.
