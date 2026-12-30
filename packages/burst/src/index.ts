// burst (node): run one command on a rented machine that is deleted afterwards.
export { BURST_STEPS, type BurstFailure, BurstFailures, type BurstStep } from "./failures.ts";
export { buildImage, type ImageOptions } from "./image.ts";
export {
  type BurstDeps,
  type MachineOptions,
  type RemoteRun,
  type RunRemote,
  START_TIMEOUT_MS,
  sweep,
  withMachine,
} from "./machine.ts";
export { MACHINE_PREFIX, machineExpiry, machineName } from "./names.ts";
export type {
  ImageState,
  Machine,
  MachineProvider,
  MachineSpec,
  MachineState,
} from "./provider.ts";
export { DEFAULT_SETUP, ENTER_HOOK, type Remote, sshRemote } from "./remote.ts";
export { type BurstOptions, runBurst } from "./run.ts";
export { looksSecret, type Snapshot, type SnapshotOptions, takeSnapshot } from "./snapshot.ts";
export { DEFAULT_LOCATION, type UbicloudOptions, ubicloud } from "./ubicloud.ts";
