// Platform-neutral root: an app's environment contract as zod schemas. Loading from the process and the
// keel-env bin live in ./node.

export {
  defineEnv,
  type EnvContract,
  type EnvSource,
  type EnvVarInfo,
  type Loaded,
  VAR_ROLES,
  type VarRole,
} from "./contract.ts";
export {
  type EnvFailure,
  EnvFailures,
  type EnvProblem,
  EnvProblems,
  type ReadFailure,
  ReadFailures,
} from "./failures.ts";
export { type SecretManifest, type SecretManifestEntry, secretManifestSchema } from "./manifest.ts";
export { formatProblems } from "./problems.ts";
export { RUNTIME_MODES, type RuntimeMode, Secret } from "./secret.ts";
export {
  type EnvEntry,
  type EnvShape,
  envGroup,
  envOneOf,
  envVar,
  type GroupRecord,
  type InferEnv,
  type OneOf,
  schemaCoversUnset,
  type VarGroup,
  type VarMeta,
  type VarRecord,
  type VarSpec,
} from "./spec.ts";
