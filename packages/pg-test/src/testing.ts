// The DockerRunner conformance kit. dockerRunnerContract holds every DockerRunner, real or fake, to one
// meaning of arguments, output, exit codes, a missing docker and the per-call environment. Its command lines
// are fixed: a fake answers them from DOCKER_RUNNER_CONTRACT_FIXTURES, a real runner runs them against
// DOCKER_RUNNER_CONTRACT_SCRIPT installed as `docker` on its PATH, so the kit needs no Docker engine.
import {
  type Contract,
  defineContract,
  type RunOptions,
  runContract,
  type TestApi,
} from "@keel-kit/contract-kit";
import type { DockerRunner } from "./docker.ts";
import type { DockerReplySource } from "./testing/docker-runner.ts";

/** A DockerRunner under test, and the same kind of runner where the docker program cannot be started. */
export interface DockerRunnerSubject {
  readonly runner: DockerRunner;
  readonly withoutDocker: DockerRunner;
}

const OUTPUT = ["keel-contract", "output"] as const;
const ARGS = ["keel-contract", "args", "a b", "$HOME;x", "*", "'q'", ""] as const;
const ENV = ["keel-contract", "env"] as const;
const VALUE = "canary-6f3a91c4";

/** A POSIX shell script that answers the contract's command lines as docker; install it as `docker`. */
export const DOCKER_RUNNER_CONTRACT_SCRIPT = `#!/bin/sh
case "$1 $2" in
  "keel-contract output") printf 'out\\n'; printf 'err\\n' >&2; exit 3 ;;
  "keel-contract args") shift 2; for a in "$@"; do printf '%s\\n' "$a"; done ;;
  "keel-contract env") printf %s "\${KEEL_DOCKER_CONTRACT_VALUE-unset}" ;;
  *) printf 'unknown command\\n' >&2; exit 1 ;;
esac
`;

/** fakeDockerRunner replies that answer the contract's command lines as the script does. */
export const DOCKER_RUNNER_CONTRACT_FIXTURES: Readonly<Record<string, DockerReplySource>> = {
  "keel-contract": ({ args, env }) => {
    if (args[1] === "output") return { code: 3, stdout: "out\n", stderr: "err\n" };
    if (args[1] === "args")
      return {
        stdout: args
          .slice(2)
          .map((a) => `${a}\n`)
          .join(""),
      };
    if (args[1] === "env") return { stdout: env["KEEL_DOCKER_CONTRACT_VALUE"] ?? "unset" };
    return { code: 1, stderr: "unknown command\n" };
  },
};

export const dockerRunnerContract: Contract<DockerRunnerSubject> =
  defineContract<DockerRunnerSubject>("docker-runner", [
    {
      name: "reports docker's exit code, stdout and stderr unchanged",
      async run({ runner }, ctx) {
        ctx.equal(await runner.run(OUTPUT), { code: 3, stdout: "out\n", stderr: "err\n" });
      },
    },
    {
      name: "passes each argument as one argument, never through a shell",
      async run({ runner }, ctx) {
        const out = await runner.run(ARGS);
        ctx.equal([out.code, out.stdout], [0, `${ARGS.slice(2).join("\n")}\n`]);
      },
    },
    {
      name: "gives docker the call's environment, for that call only",
      async run({ runner }, ctx) {
        const given = await runner.run(ENV, { env: { KEEL_DOCKER_CONTRACT_VALUE: VALUE } });
        ctx.equal([given.code, given.stdout], [0, VALUE], "with env");
        const next = await runner.run(ENV);
        ctx.equal([next.code, next.stdout], [0, "unset"], "the next call");
      },
    },
    {
      name: "reports code 127 when docker cannot be started",
      async run({ withoutDocker }, ctx) {
        ctx.equal((await withoutDocker.run(["version"])).code, 127);
      },
    },
  ]);

export const describeDockerRunnerConformance = (
  make: () => DockerRunnerSubject | Promise<DockerRunnerSubject>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(dockerRunnerContract, make, api, o);
