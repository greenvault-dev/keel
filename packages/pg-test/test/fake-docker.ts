// The unit tests' docker: the package's fake DockerRunner with replies for a container that starts and runs.
import {
  type DockerReplySource,
  type FakeDockerRunner,
  fakeDockerRunner,
} from "../src/testing/docker-runner.ts";

export const IMAGE: string = `postgres:17@sha256:${"a".repeat(64)}`;
export const CONTAINER_ID = "0123456789ab";

/** A docker that inspects, runs, publishes a port, reports the container running and removes it. */
export function workingDocker(extra: Record<string, DockerReplySource> = {}): FakeDockerRunner {
  return fakeDockerRunner({
    ps: { stdout: "" },
    image: { stdout: '{"/var/lib/postgresql/data":{}}\n' },
    run: { stdout: `${CONTAINER_ID}\n` },
    port: { stdout: "127.0.0.1:49153\n" },
    inspect: { stdout: "true\n" },
    logs: { stdout: "" },
    rm: {},
    ...extra,
  });
}

/** The arguments of the first call to `subcommand`, or [] when there was none. */
export function argsOf(docker: FakeDockerRunner, subcommand: string): readonly string[] {
  return docker.calls.find((c) => c.args[0] === subcommand)?.args ?? [];
}
