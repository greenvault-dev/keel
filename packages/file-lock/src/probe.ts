// The probe seam: who this process is, and whether a pid is alive. The system probe reads the platform;
// the fake in ./testing/probe answers from a set.
import { hostname } from "node:os";
import { randomToken, systemRandom } from "@keel-kit/base";
import { codeOf } from "./failures.ts";

/** Identity and liveness evidence. A lock's options take these four fields; a probe spreads into them. */
export interface Probe {
  readonly host: string;
  readonly pid: number;
  /** Once per process: a restarted process with a recycled pid gets a new one. */
  readonly instanceId: string;
  /** True while a process with this pid exists, including one this process may not signal (EPERM). */
  readonly isAlive: (pid: number) => boolean;
}

/** `kill(pid, 0)`: success or EPERM is alive; ESRCH, and anything else, is dead. */
function isAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return codeOf(e) === "EPERM";
  }
}

let own: Probe | undefined;

/** The platform probe: os.hostname, process.pid, an instanceId minted once per process, and kill(pid, 0). */
export function systemProbe(): Probe {
  own ??= {
    host: hostname(),
    pid: process.pid,
    instanceId: randomToken(systemRandom, 12),
    isAlive,
  };
  return own;
}
