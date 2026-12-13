// cli-pin (node): install, verify, resolve and prune exactly one pinned agent CLI per backend pin file.
export {
  type CacheOptions,
  DEFAULT_STALL_MS,
  defaultCacheRoot,
  defaultLockRoot,
  type LockOptions,
} from "./cache.ts";
export { type PinFailure, PinFailures } from "./failures.ts";
export { ensurePinned, type InstallOptions, installPinned } from "./install.ts";
export {
  type Pin,
  type PinRef,
  PinSchema,
  type PinUpstream,
  type PlatformPin,
  readPin,
} from "./pin.ts";
export { currentPlatform, PLATFORMS, type Platform } from "./platform.ts";
export {
  type PinKey,
  PRUNE_ENTRY_KINDS,
  type PruneEntry,
  type PruneEntryKind,
  type PruneOptions,
  type PruneResult,
  planPrune,
  prunePins,
} from "./prune.ts";
export { DEFAULT_MAX_TARBALL_BYTES } from "./registry.ts";
export { type HashReleaseOptions, hashRelease, type PlatformTarget } from "./release.ts";
export { type Installed, resolvePinned, verifyArtifacts } from "./resolve.ts";
