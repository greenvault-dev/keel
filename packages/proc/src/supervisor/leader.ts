// The persistent group leader and the holder, both children of the supervisor (node builtins only, so they
// start fast). A leader leads its own process group and starts one command in it; while the leader lives,
// the group's id cannot pass to another process, so a stop never hits a stranger. It survives TERM until
// its command is gone, and when the supervisor vanishes without stopping it, it KILLs its whole group.
// A holder only waits: its argv names the resource it holds, for tools that look at the process table.
import { type ChildProcess, spawn } from "node:child_process";
import { closeSync } from "node:fs";

interface Spec {
  cmd: string;
  args: string[];
  cwd?: string;
  env: Record<string, string>;
  /**
   * The leader's own descriptors the command writes stdout and stderr to; the leader closes them once the
   * command runs, so the reader sees the end of the output when the command's group closes them. Without
   * them the command inherits the leader's stdout and stderr (a log file).
   */
  outFds?: [number, number];
}

function send(message: unknown): void {
  if (process.connected) process.send?.(message, () => {});
}

function killOwnGroup(): void {
  try {
    process.kill(-process.pid, "SIGKILL");
  } catch {
    // Already gone.
  }
  process.exit(0);
}

function leader(): void {
  let command: ChildProcess | undefined;
  let done = false;
  let stopping = false;
  const stop = (): void => {
    stopping = true;
    if (command === undefined || done) process.exit(0);
  };
  for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(sig, stop);
  process.on("disconnect", killOwnGroup);
  process.once("message", (spec: Spec) => {
    command = spawn(spec.cmd, spec.args, {
      env: spec.env,
      stdio: ["ignore", spec.outFds?.[0] ?? "inherit", spec.outFds?.[1] ?? "inherit"],
      ...(spec.cwd === undefined ? {} : { cwd: spec.cwd }),
    });
    for (const fd of new Set(spec.outFds ?? [])) {
      try {
        closeSync(fd);
      } catch {
        // Not open.
      }
    }
    command.once("spawn", () => send({ ready: true, pid: command?.pid }));
    command.once("error", (e: NodeJS.ErrnoException) => {
      done = true;
      send({ error: e.code ?? "spawn failed" });
    });
    command.once("exit", (code, signal) => {
      done = true;
      send({ exited: { code, signal } });
      if (stopping) process.exit(0);
    });
  });
}

function holder(): void {
  process.on("disconnect", () => process.exit(0));
}

if (process.argv[2] === "leader") leader();
else if (process.argv[2] === "hold") holder();
else process.exit(2);
