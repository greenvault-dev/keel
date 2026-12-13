// Starts the persistent group leader (supervisor/leader.ts) and talks to it: the one way proc runs a long-lived
// command it must be able to stop later. The supervisor launches through it, and so does startService under
// the in-process owner. The claim is on the leader, whose argv never changes: a command that retitles itself
// (process.title) or exits early leaving children behind still has a living, recognisable group leader.
import { type ChildProcess, type StdioOptions, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { type ProcessClaim, processClaim } from "./claims.ts";

/** The leader program, as source or as built JavaScript beside this module. */
export const LEADER_PATH: string = fileURLToPath(
  new URL(`./supervisor/leader.${import.meta.url.endsWith(".ts") ? "ts" : "js"}`, import.meta.url),
);

/** What the leader runs. */
export interface LeaderCommand {
  cmd: string;
  args: readonly string[];
  cwd?: string;
  env: Record<string, string>;
  /** The leader's descriptors for the command's stdout and stderr; see leader.ts. */
  outFds?: [number, number];
}

/** How the command ended, as the leader reported it. */
export interface LeaderExit {
  code: number | null;
  signal: string | null;
}

export interface Leader {
  readonly child: ChildProcess;
  /** The leader's pid, which is also its group's id. */
  readonly pid: number;
  /** The claim on the leader's group, named for people. */
  readonly claim: ProcessClaim;
  /** Hands the leader its command; resolves once it runs, or with why it did not. Call once. */
  run(c: LeaderCommand): Promise<{ pid: number } | { error: string }>;
  /** The command's exit, once the leader reported it. */
  exit(): LeaderExit | undefined;
  /** True once the leader process itself is gone. */
  gone(): boolean;
}

type LeaderMessage = { ready?: boolean; pid?: number; error?: string; exited?: LeaderExit };

/**
 * Spawns a leader (`role` is `["leader", name]`) or a holder (`["hold", type, id]`) detached, in its own
 * group, with an IPC channel. undefined when it could not start. Its 'error' events are absorbed: a spawn
 * that fails late or a send on a closed channel must never crash the caller.
 */
export function spawnLeader(
  name: string,
  role: readonly string[],
  stdio: StdioOptions,
): Leader | undefined {
  const args = [LEADER_PATH, ...role];
  const child = spawn(process.execPath, args, { detached: true, env: {}, stdio });
  child.on("error", () => {});
  const pid = child.pid;
  if (pid === undefined) return undefined;
  let exit: LeaderExit | undefined;
  let gone = false;
  const ready: ((m: { pid: number } | { error: string }) => void)[] = [];
  const settle = (m: { pid: number } | { error: string }): void => {
    for (const r of ready.splice(0)) r(m);
  };
  child.on("message", (m: LeaderMessage) => {
    if (m.ready === true && m.pid !== undefined) settle({ pid: m.pid });
    else if (m.error !== undefined) settle({ error: m.error });
    else if (m.exited !== undefined) exit = m.exited;
  });
  child.once("exit", () => {
    gone = true;
    settle({ error: "the group leader exited" });
  });
  return {
    child,
    pid,
    claim: processClaim(name, { pid, pgid: pid }, process.execPath, args),
    run(c) {
      return new Promise((resolve) => {
        if (gone) {
          resolve({ error: "the group leader exited" });
          return;
        }
        ready.push(resolve);
        const spec = {
          cmd: c.cmd,
          args: [...c.args],
          env: c.env,
          ...(c.cwd === undefined ? {} : { cwd: c.cwd }),
          ...(c.outFds === undefined ? {} : { outFds: c.outFds }),
        };
        try {
          child.send(spec, (e) => {
            if (e !== null) settle({ error: e.message });
          });
        } catch (e) {
          settle({ error: e instanceof Error ? e.message : String(e) });
        }
      });
    },
    exit: () => exit,
    gone: () => gone,
  };
}
