// test-gate (node): run a repository's full test command under a machine lock shared by its clones and
// worktrees, with worker sizing from idle cores.
export { GATE_ENV } from "./env.ts";
export { gateLockPath, type PoolKeyOptions, poolKey } from "./pool.ts";
export {
  GATE_GRACE_MS,
  GATE_SIGNALS,
  type GateSignal,
  type KillGroup,
  type RunGatedDeps,
  runGated,
} from "./run.ts";
export { pickWorkers, type WorkerInputs } from "./workers.ts";
