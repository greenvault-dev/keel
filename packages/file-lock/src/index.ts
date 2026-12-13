// The one cross-process lock (Node): a mkdir directory with a 0600 holder record, judged stale by pid
// evidence or by progress, released by token. It never throws for a file-system condition.
export { type LockErrno, type LockFailure, LockFailures } from "./failures.ts";
export {
  describeHolder,
  type LockHolder,
  type LockHolderInfo,
  LockHolderInfoSchema,
  LockHolderSchema,
  readHolder,
} from "./holder.ts";
export type { Liveness } from "./judge.ts";
export { LABEL_URL_TEXT, lockLabel } from "./label.ts";
export {
  type AcquireOptions,
  acquire,
  type LockHandle,
  type LockOptions,
  type Released,
  type ReleaseOptions,
  releaseByToken,
  tryAcquire,
} from "./lock.ts";
export { type Probe, systemProbe } from "./probe.ts";
