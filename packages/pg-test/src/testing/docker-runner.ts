// The fake DockerRunner: answers by the docker subcommand (the first argument), records every call with the
// environment it was given, and starts nothing. A subcommand without a reply reports 127, as a missing
// docker does.
import { EXEC_EXIT } from "@keel-kit/proc";
import type { DockerRunner, DockerRunOptions } from "../docker.ts";

/** What a docker call answers. Defaults: code 0, empty output. */
export interface DockerReply {
  code?: number;
  stdout?: string;
  stderr?: string;
}

/** One recorded call: its arguments and the environment laid over the runner's own for it. */
export interface DockerCall {
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
}

/** A reply, or a function of the call that returns one (to answer from arguments or environment). */
export type DockerReplySource = DockerReply | ((call: DockerCall) => DockerReply);

export type FakeDockerRunner = DockerRunner & {
  /** Every call so far, oldest first. */
  readonly calls: readonly DockerCall[];
  /** Adds or replaces the reply of a subcommand. */
  set(subcommand: string, reply: DockerReplySource): void;
};

/** A fake DockerRunner over replies keyed by subcommand (`run`, `ps`, `image`, `port`, `rm`, ...). */
export function fakeDockerRunner(
  replies: Readonly<Record<string, DockerReplySource>> = {},
): FakeDockerRunner {
  const table = new Map<string, DockerReplySource>(Object.entries(replies));
  const calls: DockerCall[] = [];
  return {
    calls,
    set(subcommand, reply) {
      table.set(subcommand, reply);
    },
    run(args: readonly string[], o?: DockerRunOptions) {
      const call: DockerCall = { args: [...args], env: { ...o?.env } };
      calls.push(call);
      const source = table.get(args[0] ?? "");
      if (source === undefined) {
        return Promise.resolve({
          code: EXEC_EXIT.cannotStart,
          stdout: "",
          stderr: `no reply for docker ${args[0] ?? ""}`,
        });
      }
      const r = typeof source === "function" ? source(call) : source;
      return Promise.resolve({ code: r.code ?? 0, stdout: r.stdout ?? "", stderr: r.stderr ?? "" });
    },
  };
}
