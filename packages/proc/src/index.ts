// proc (node): process ownership. This entry holds the process table, group spawn and kill, bounded runs,
// the Exec seam, the failure set, claims, the Stopper seam, holder records, teardown and the in-process
// owner. The supervisor, leases and launch.json services are subpaths.

export {
  argvSig,
  type Claim,
  claimKey,
  claimRunning,
  claimWhat,
  DEFAULT_TTL_MS,
  type DirClaim,
  type LockClaim,
  type OwnedRecord,
  type ProcessClaim,
  processClaim,
  type ResourceClaim,
} from "./claims.ts";
export {
  type BoundedRun,
  boundedExec,
  DEFAULT_GRACE_MS,
  DEFAULT_TAIL_LINES,
  DRAIN_MS,
  EXEC_DEFAULT_TIMEOUT_MS,
  EXEC_EXIT,
  type Exec,
  type ExecOptions,
  type ExecOutput,
  exitCodeOf,
  type LineVerdict,
  type RunBoundedOptions,
  runBounded,
} from "./exec.ts";
export {
  LAUNCH_CONFIG_PROBLEMS,
  type LaunchConfigProblem,
  type ProcFailure,
  ProcFailures,
} from "./failures.ts";
export { createHolders, type HolderRecord, type Holders, type HoldersOptions } from "./holders.ts";
export {
  assertForeignGroup,
  GROUP_POLL_MS,
  KILL_WAIT_MS,
  type KillGroupOptions,
  type KillGroupOutcome,
  killGroup,
  ownProcessGroup,
} from "./kill.ts";
export {
  findOwnerPid,
  type OwnerOptions,
  type Proc,
  PS_ARGS,
  parsePs,
  readProcs,
} from "./ps.ts";
export {
  type Child,
  type ChildExit,
  type ExtraFd,
  type GroupSignal,
  type SpawnGroup,
  type SpawnGroupOptions,
  type StdioMode,
  type StdioSpec,
  spawnGroup,
} from "./spawn.ts";
export { createStopperRegistry, type Stopper, type StopperRegistry } from "./stopper.ts";
export {
  assertRemovableDir,
  executePlan,
  findOrphans,
  type InProcessOwner,
  type InProcessOwnerOptions,
  inProcessOwner,
  type NodeTeardownOptions,
  nodeTeardownDeps,
  removeClaimedDir,
  STEP_TIMEOUT_MS,
  type TeardownAction,
  type TeardownDeps,
  teardownPlan,
  watchdogVerdict,
} from "./teardown.ts";
