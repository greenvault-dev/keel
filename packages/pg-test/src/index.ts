// pg-test (node): the real-Postgres harness for Vitest. The default DockerRunner runs docker through proc's
// bounded exec; the seam's contract and fake are in ./testing.
export { type ResetOption, type TestDatabase, testDatabase } from "./database.ts";
export {
  DOCKER_TIMEOUT_MS,
  type DockerRunner,
  type DockerRunOptions,
  dockerRunner,
} from "./docker.ts";
export { assertLocalHost, type HostFailure, HostFailures } from "./host.ts";
export { PG_TEST_URL_ENV, POSTGRES_TEST_IMAGE } from "./image.ts";
export type { ResetSchemas } from "./reset.ts";
export {
  createGlobalSetup,
  DEFAULT_POOL_MAX,
  type HarnessContext,
  type HarnessOptions,
} from "./setup.ts";
export { barrier, locksHeld } from "./sync.ts";
