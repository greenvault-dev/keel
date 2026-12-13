// The conformance kits. execContract holds every Exec, real or fake, to one meaning of exit codes, output,
// environment, working directory, deadlines and missing programs. Its command lines are fixed: a real Exec
// runs them through sh, a fake answers them from EXEC_CONTRACT_FIXTURES. stopperContract holds every
// Stopper to idempotent stops and an honest isGone.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type Contract,
  defineContract,
  type RunOptions,
  runContract,
  type TestApi,
} from "@keel-kit/contract-kit";
import type { Exec } from "./exec.ts";
import type { Stopper } from "./stopper.ts";
import { type ExecFixtureSource, execKey } from "./testing/exec.ts";

/**
 * An Exec under test. A real one needs sh and sleep on its environment's PATH. The contract sets
 * PROC_CONTRACT_ABSENT in the running process for one case and expects the command not to see it.
 */
export interface ExecSubject {
  readonly exec: Exec;
}

const OUTPUT = ["-c", 'printf "out\\n"; printf "err\\n" >&2; exit 3'] as const;
const ECHO_VALUE = ["-c", 'printf %s "$PROC_CONTRACT_VALUE"'] as const;
const ECHO_ABSENT = ["-c", 'printf %s "${PROC_CONTRACT_ABSENT-unset}"'] as const;
const PWD = ["-c", "pwd"] as const;
const SLOW = ["-c", "sleep 5"] as const;
const SELF_TERM = ["-c", "kill -TERM $$"] as const;
const MISSING = "proc-contract-missing-command";
const VALUE = "canary-5be1c0d2";

/** fakeExec fixtures that answer execContract's command lines as a real Exec does. */
export const EXEC_CONTRACT_FIXTURES: Readonly<Record<string, ExecFixtureSource>> = {
  [execKey("sh", OUTPUT)]: { code: 3, stdout: "out\n", stderr: "err\n" },
  [execKey("sh", ECHO_VALUE)]: (call) => ({ stdout: call.env["PROC_CONTRACT_VALUE"] ?? "" }),
  [execKey("sh", ECHO_ABSENT)]: (call) => ({ stdout: call.env["PROC_CONTRACT_ABSENT"] ?? "unset" }),
  [execKey("sh", PWD)]: (call) => ({ stdout: `${call.cwd ?? "."}\n` }),
  [execKey("sh", SLOW)]: { durationMs: 5000 },
  [execKey("sh", SELF_TERM)]: { code: 143 },
};

export const execContract: Contract<ExecSubject> = defineContract<ExecSubject>("exec", [
  {
    name: "reports the exit code, stdout and stderr as the command wrote them",
    async run({ exec }, ctx) {
      ctx.equal(await exec("sh", OUTPUT), { code: 3, stdout: "out\n", stderr: "err\n" });
    },
  },
  {
    name: "gives the command the call's env",
    async run({ exec }, ctx) {
      const out = await exec("sh", ECHO_VALUE, { env: { PROC_CONTRACT_VALUE: VALUE } });
      ctx.equal([out.code, out.stdout], [0, VALUE]);
    },
  },
  {
    name: "gives the command no variable it was not given, not even this process's own",
    async run({ exec }, ctx) {
      const before = process.env["PROC_CONTRACT_ABSENT"];
      process.env["PROC_CONTRACT_ABSENT"] = "leaked";
      ctx.onCleanup(() => {
        if (before === undefined) delete process.env["PROC_CONTRACT_ABSENT"];
        else process.env["PROC_CONTRACT_ABSENT"] = before;
      });
      const out = await exec("sh", ECHO_ABSENT);
      ctx.equal([out.code, out.stdout], [0, "unset"]);
    },
  },
  {
    name: "runs the command in the call's cwd",
    async run({ exec }, ctx) {
      const out = await exec("sh", PWD, { cwd: "/" });
      ctx.equal([out.code, out.stdout], [0, "/\n"]);
    },
  },
  {
    name: "reports a passed deadline as code 124",
    async run({ exec }, ctx) {
      const out = await exec("sh", SLOW, { timeoutMs: 50 });
      ctx.equal(out.code, 124);
    },
  },
  {
    name: "reports a command that cannot start as code 127",
    async run({ exec }, ctx) {
      const out = await exec(MISSING, []);
      ctx.equal(out.code, 127);
    },
  },
  {
    name: "reports a child ended by a signal as 128 plus the signal number",
    async run({ exec }, ctx) {
      const out = await exec("sh", SELF_TERM);
      ctx.equal(out.code, 143);
    },
  },
]);

export const describeExecConformance = (
  make: () => ExecSubject | Promise<ExecSubject>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(execContract, make, api, o);

/** A Stopper under test, and a way to bring up a fresh resource of its type. */
export interface StopperSubject {
  readonly stopper: Stopper;
  /** Starts a resource the stopper may stop and returns its id; each call a new one. */
  start(): Promise<string>;
  /** An id that names no running resource. */
  readonly absentId: string;
}

export const stopperContract: Contract<StopperSubject> = defineContract<StopperSubject>("stopper", [
  {
    name: "a running resource is not gone",
    async run(s, ctx) {
      const id = await s.start();
      ctx.onCleanup(() => s.stopper.stop(id));
      ctx.equal(await s.stopper.isGone(id), false);
    },
  },
  {
    name: "isGone is true after stop",
    async run(s, ctx) {
      const id = await s.start();
      await s.stopper.stop(id);
      ctx.equal(await s.stopper.isGone(id), true);
    },
  },
  {
    name: "a second stop resolves and the resource stays gone",
    async run(s, ctx) {
      const id = await s.start();
      await s.stopper.stop(id);
      await s.stopper.stop(id);
      ctx.equal(await s.stopper.isGone(id), true);
    },
  },
  {
    name: "stop of an id that runs nothing resolves, and it is gone",
    async run(s, ctx) {
      await s.stopper.stop(s.absentId);
      ctx.equal(await s.stopper.isGone(s.absentId), true);
    },
  },
  {
    name: "stopping one resource leaves another running",
    async run(s, ctx) {
      const a = await s.start();
      const b = await s.start();
      ctx.onCleanup(() => s.stopper.stop(b));
      await s.stopper.stop(a);
      ctx.equal([await s.stopper.isGone(a), await s.stopper.isGone(b)], [true, false]);
    },
  },
]);

export const describeStopperConformance = (
  make: () => StopperSubject | Promise<StopperSubject>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(stopperContract, make, api, o);

/** A node HTTP server that listens on PORT, answers every request with 200 and prints its URL. */
export const AUTO_PORT_SERVER: string = [
  "const port = Number(process.env.PORT);",
  'require("node:http").createServer((q, s) => s.end("ok"))',
  '  .listen(port, "127.0.0.1", () => console.log(`listening on http://localhost:${port}`));',
].join("\n");

/**
 * The autoPort fixture: writes `<projectDir>/.claude/launch.json` with one entry, `name`, that runs
 * AUTO_PORT_SERVER under this node with `autoPort: true`, and returns the name.
 */
export function writeAutoPortLaunch(projectDir: string, name = "web"): string {
  mkdirSync(join(projectDir, ".claude"), { recursive: true });
  const launch = {
    version: "0.0.1",
    configurations: [
      {
        name,
        runtimeExecutable: process.execPath,
        runtimeArgs: ["-e", AUTO_PORT_SERVER],
        autoPort: true,
      },
    ],
  };
  writeFileSync(join(projectDir, ".claude", "launch.json"), JSON.stringify(launch, null, 2));
  return name;
}
