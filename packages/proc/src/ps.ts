// The process table: one row per process, parsed from `ps`, and the owner a session hangs off. Pure, except
// readProcs, which runs ps through an injected Exec.
import type { Exec } from "./exec.ts";

export interface Proc {
  pid: number;
  ppid: number;
  /** The process group: a group outlives its leader while any member runs, and its id is never reused meanwhile. */
  pgid: number;
  /** The full command line as ps prints it: program and arguments joined by spaces. */
  cmd: string;
}

/** The arguments of the ps call parsePs reads: every process, no header, unlimited width. */
export const PS_ARGS: readonly string[] = ["-A", "-ww", "-o", "pid=,ppid=,pgid=,command="];

const ROW = /^\s*(\d+)\s+(\d+)\s+(\d+)(?:\s+(.*))?$/;

/** Rows of `ps -A -ww -o pid=,ppid=,pgid=,command=`. A header, a blank line or any other non-row is skipped. */
export function parsePs(text: string): Proc[] {
  const procs: Proc[] = [];
  for (const line of text.split("\n")) {
    const m = ROW.exec(line.replace(/\r$/, ""));
    if (m === null) continue;
    procs.push({
      pid: Number(m[1]),
      ppid: Number(m[2]),
      pgid: Number(m[3]),
      cmd: (m[4] ?? "").trimEnd(),
    });
  }
  return procs;
}

/** The process table now, through exec. An empty list when ps fails; the caller decides what that means. */
export async function readProcs(exec: Exec): Promise<Proc[]> {
  const out = await exec("ps", PS_ARGS);
  return out.code === 0 ? parsePs(out.stdout) : [];
}

export interface OwnerOptions {
  /** Program names that own a session: the first ancestor running one of them wins. Default ["claude"]. */
  readonly ownerNames?: readonly string[];
  /**
   * Program names of ancestors that end with the call that started them, so they never own a session.
   * Default ["npm", "npx", "pnpm", "node"]; a shell running `-c` is always transient.
   */
  readonly transientNames?: readonly string[];
}

const OWNER_NAMES: readonly string[] = ["claude"];
const TRANSIENT_NAMES: readonly string[] = ["npm", "npx", "pnpm", "node"];

const argvOf = (cmd: string): string[] => cmd.trim().split(/\s+/);
const baseName = (arg: string | undefined): string => (arg ?? "").split("/").pop() ?? "";

/**
 * The pid that owns a session started by selfPid: walking up from selfPid's parent, the first ancestor whose
 * program (in its first two arguments, so `node /path/claude` counts) is an owner name; otherwise the first
 * ancestor that is not transient. Never selfPid itself and never pid 1. Undefined when the chain is empty.
 */
export function findOwnerPid(
  procs: readonly Proc[],
  selfPid: number,
  o?: OwnerOptions,
): number | undefined {
  const owners = new Set(o?.ownerNames ?? OWNER_NAMES);
  const transient = new Set(o?.transientNames ?? TRANSIENT_NAMES);
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const chain: Proc[] = [];
  const seen = new Set<number>([selfPid]);
  const self = byPid.get(selfPid);
  for (
    let p = self === undefined ? undefined : byPid.get(self.ppid);
    p !== undefined && p.pid > 1 && !seen.has(p.pid);
    p = byPid.get(p.ppid)
  ) {
    seen.add(p.pid);
    chain.push(p);
  }
  const isOwner = (p: Proc): boolean =>
    argvOf(p.cmd)
      .slice(0, 2)
      .some((a) => owners.has(baseName(a)));
  const isTransient = (p: Proc): boolean => {
    const [first, second] = argvOf(p.cmd);
    const prog = baseName(first);
    return transient.has(prog) || (prog.endsWith("sh") && second === "-c");
  };
  return (chain.find(isOwner) ?? chain.find((p) => !isTransient(p)))?.pid;
}
