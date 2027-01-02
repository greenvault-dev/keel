# @keel-kit/proc

## 0.1.0

### Minor Changes

- aeb9c9a: Drive leased Android sessions with adb. Install and launch apps, verify grants, append settings, run shell commands, capture screenshots and read logcat by mark. Android and iOS adapters now share caller and lease validation.
- 7567f84: Add leased physical iOS sessions, persistent WebDriverAgent control, CoreDevice operations and signed measurement harness commands. Share command selection and caller identity, and guard long-running process groups against owner loss.
- 5469af0: First release of proc, the one owner of process ownership.
  
  - Root: the process table (`Proc` with its process group, `parsePs`, `PS_ARGS`, `findOwnerPid`, `readProcs`), group spawn with extra file descriptors (`spawnGroup`), group kill with TERM, grace and KILL (`killGroup`, `assertForeignGroup`), bounded runs with a deadline, an abort signal, line callbacks and a tail (`runBounded`), the Exec seam with `boundedExec`, and `ProcFailures` with the kinds `spawn_failed`, `port_in_use`, `server_not_up`, `server_exited`, `lease_held`, `no_lease`, `state_unreadable`, `aborted`, `session_exists` and `bad_launch_config` (`LAUNCH_CONFIG_PROBLEMS`). Typed claims on processes, resources, locks and directories (`Claim`, `OwnedRecord`, `processClaim`, `claimRunning`), the Stopper seam with `createStopperRegistry`, machine-wide holder records (`createHolders`), a pure teardown plan with an executor that never lets one failure stop the rest (`teardownPlan`, `executePlan`, `findOrphans`, `watchdogVerdict`, `nodeTeardownDeps`) and the in-process owner for one-shots (`inProcessOwner`).
  - `./supervisor`: the detached session supervisor (`Supervisor`) with persistent group leaders, adoption by name, holder processes, an idle TTL refreshed by every call, bounded cleanup after a killed CLI, `onSignals`, and `readSession` and `readSessions` for orphan sweeps.
  - `./lease`: exclusive device leases (`claimLease`, `currentLease`, `requireLease`, `releaseLease`) that end with their owner process unless external.
  - `./service`: launch.json services (`readLaunchConfig`, `startService`) under a persistent group leader, with autoPort, `freePort`, `portFree` and `scrapeLocalUrl`.
  - `./testing`: `execContract`, `describeExecConformance`, `EXEC_CONTRACT_FIXTURES`, `stopperContract`, `describeStopperConformance` and `writeAutoPortLaunch`; `./testing/exec`: `fakeExec` and `execKey`; `./testing/stopper`: `fakeStopper`; `./testing/teardown`: `recordingTeardownDeps` and `memoryHolders`.
  - The supervisor's socket directory, also when it lies in the shared `/tmp`, is made with base's `ensurePrivateDir`, which refuses a link or another user's folder.
  - `Supervisor.request` rejects with an `invalid` SupervisorError for an unknown op or a malformed request, instead of never settling.
  - `startService` passes only the caller's base variables (`BASE_ENV_NAMES`, exported from `./service`, and `LC_*`) by default, not its whole environment; `o.env` and the launch entry's `env` add the rest.
  - A working directory that does not exist is named in `spawn_failed`, from `spawnGroup`, `Supervisor.launch` and `startService`, instead of reading like a missing program.
  - A dir claim teardown would refuse is refused when claimed. `assertRemovableDir` checks the path as written and with its parent's links resolved, so `/private/tmp`, `os.tmpdir()` and a path through a link are judged by where they lead; it also refuses the temporary folders and their ancestors, a directory two levels below the root outside a temporary folder (`/usr/local`), a direct child of home and a trailing separator. A resource claim of a type without a stopper is refused when claimed. `status().exited` is keyed by the pid `launch` returned. killGroup's refusals name which group they protect.
  - `server_exited` names the exit code or signal, and a leader that did not start says so in `spawn_failed`. A service that prints no URL gets the loopback address that answered in its `url`, not `localhost`.
  - `readLaunchConfig` takes a project directory relative to the working directory. `portFree` refuses a port outside 1 to 65535, `claimLease` an empty device name and `Supervisor.start` an `ownerPid` that is not running, each with an InvariantError.
  - `startService` under the in-process owner settles when the program cannot start (EACCES, ENOENT) even in a script with nothing else to do; before, the process could exit with the start still pending.
  - `spawnGroup`, `runBounded` and `boundedExec` name the reason a program could not start (`ENOENT` or `EACCES`), as `startService` and `Supervisor.launch` do.
  - `Supervisor.start` refuses a `ttlMs`, `tickMs` or `startTimeoutMs` that is not positive, a negative `graceMs` and a session name that is not plain with an InvariantError naming the field and the allowed form, instead of `spawn_failed` with a malformed configuration.
  - Dropping the last hold on a resource removes its folder under `holders/`.

### Patch Changes

- cda4090: Add npm keywords and describe the published package in the README.
- Updated dependencies [f94b114]
- Updated dependencies [5469af0]
- Updated dependencies [0279e78]
- Updated dependencies [f94b114]
- Updated dependencies [5469af0]
- Updated dependencies [f94b114]
- Updated dependencies [f94b114]
- Updated dependencies [a221445]
- Updated dependencies [0279e78]
- Updated dependencies [cda4090]
- Updated dependencies [7567f84]
- Updated dependencies [f38e2bf]
- Updated dependencies [5469af0]
- Updated dependencies [5469af0]
- Updated dependencies [384e86d]
  - @keel-kit/base@0.1.0
  - @keel-kit/drive@0.1.0
  - @keel-kit/file-lock@0.1.0
  - @keel-kit/file-store@0.1.0
  - @keel-kit/contract-kit@0.1.0
  - @keel-kit/result@0.1.0
  - @keel-kit/log@0.1.0
