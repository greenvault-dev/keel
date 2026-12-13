// The DockerRunner kit against the fake and against dockerRunner() itself, whose docker is the kit's script
// on PATH: no Docker engine needed.
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { afterAll, vi } from "vitest";
import { dockerRunner } from "../src/index.ts";
import { fakeDockerRunner } from "../src/testing/docker-runner.ts";
import {
  DOCKER_RUNNER_CONTRACT_FIXTURES,
  DOCKER_RUNNER_CONTRACT_SCRIPT,
  describeDockerRunnerConformance,
} from "../src/testing.ts";

const root = mkdtempSync(join(tmpdir(), "pg-test-docker-"));
const withScript = join(root, "bin");
const empty = join(root, "empty");
mkdirSync(withScript);
mkdirSync(empty);
writeFileSync(join(withScript, "docker"), DOCKER_RUNNER_CONTRACT_SCRIPT);
chmodSync(join(withScript, "docker"), 0o755);
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describeDockerRunnerConformance(
  () => ({
    runner: fakeDockerRunner(DOCKER_RUNNER_CONTRACT_FIXTURES),
    withoutDocker: fakeDockerRunner(),
  }),
  vitestApi,
  { label: "fakeDockerRunner" },
);

/** dockerRunner() as an application builds it, with PATH pointing at `dir` when it is built. */
function runnerOn(dir: string) {
  vi.stubEnv("PATH", dir);
  try {
    return dockerRunner();
  } finally {
    vi.unstubAllEnvs();
  }
}

describeDockerRunnerConformance(
  () => ({ runner: runnerOn(withScript), withoutDocker: runnerOn(empty) }),
  vitestApi,
  { label: "dockerRunner" },
);
