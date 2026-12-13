---
"@keel-kit/proc": minor
---

First release of proc, the one owner of process ownership.

- Root: the process table (`Proc` with its process group, `parsePs`, `PS_ARGS`, `findOwnerPid`, `readProcs`), group spawn with extra file descriptors (`spawnGroup`), group kill with TERM, grace and KILL (`killGroup`, `assertForeignGroup`), bounded runs with a deadline, an abort signal, line callbacks and a tail (`runBounded`), the Exec seam with `boundedExec`, and `ProcFailures` with the kinds `spawn_failed`, `port_in_use`, `server_not_up`, `server_exited`, `lease_held`, `no_lease`, `state_unreadable`, `aborted`, `session_exists` and `bad_launch_config` (`LAUNCH_CONFIG_PROBLEMS`). Typed claims on processes, resources, locks and directories (`Claim`, `OwnedRecord`, `processClaim`, `claimRunning`), the Stopper seam with `createStopperRegistry`, machine-wide holder records (`createHolders`), a pure teardown plan with an executor that never lets one failure stop the rest (`teardownPlan`, `executePlan`, `findOrphans`, `watchdogVerdict`, `nodeTeardownDeps`) and the in-process owner for one-shots (`inProcessOwner`).
- `./supervisor`: the detached session supervisor (`Supervisor`) with persistent group leaders, adoption by name, holder processes, an idle TTL refreshed by every call, bounded cleanup after a killed CLI, `onSignals`, and `readSession` and `readSessions` for orphan sweeps.
- `./lease`: exclusive device leases (`claimLease`, `currentLease`, `requireLease`, `releaseLease`) that end with their owner process unless external.
- `./service`: launch.json services (`readLaunchConfig`, `startService`) under a persistent group leader, with autoPort, `freePort`, `portFree` and `scrapeLocalUrl`.
- `./testing`: `execContract`, `describeExecConformance`, `EXEC_CONTRACT_FIXTURES`, `stopperContract`, `describeStopperConformance` and `writeAutoPortLaunch`; `./testing/exec`: `fakeExec` and `execKey`; `./testing/stopper`: `fakeStopper`; `./testing/teardown`: `recordingTeardownDeps` and `memoryHolders`.
- The supervisor's socket directory, also when it lies in the shared `/tmp`, is made with base's `ensurePrivateDir`, which refuses a link or another user's folder.
- `Supervisor.request` rejects with an `invalid` SupervisorError for an unknown op or a malformed request, instead of never settling.
- `startService` passes only the caller's base variables (`BASE_ENV_NAMES`, exported from `./service`, and `LC_*`) by default, not its whole environment; `o.env` and the launch entry's `env` add the rest.
- A working directory that does not exist is named in `spawn_failed`, from `spawnGroup`, `Supervisor.launch` and `startService`, instead of reading like a missing program.
- A dir claim teardown would refuse (relative, the root or a child of it, the home directory or an ancestor) is refused when claimed. `status().exited` is keyed by the pid `launch` returned. killGroup's refusals name which group they protect.
