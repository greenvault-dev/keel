// Group kill: TERM (and CONT, so a stopped group sees it), a grace period, then KILL, on the whole group.
// It never signals pid 0 or 1, a value that is not a whole pid, or the caller's own group: kill(-1) would
// signal every process of the user, and kill(0) the caller's own group.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { type Clock, errorCode } from "@keel-kit/base";
import { invariant } from "@keel-kit/result";

export interface KillGroupOptions {
  /** How long the group has after TERM before KILL. */
  graceMs: number;
  clock: Clock;
}

export interface KillGroupOutcome {
  /** The group existed, was signalled, and is gone now. */
  killed: boolean;
  /** TERM was not enough and KILL was sent. */
  escalated: boolean;
}

/** How often a dying group is checked. An estimate: TERM to gone took about 1 ms for a shell and a sleep. */
export const GROUP_POLL_MS = 10;
/** How long a KILLed group may take to disappear before killGroup gives up. An estimate, see the notes. */
export const KILL_WAIT_MS = 2000;

let ownGroup: number | null | undefined;

/** This process's own process group: /proc on Linux, ps elsewhere; null when neither answers. */
export function ownProcessGroup(): number | null {
  if (ownGroup !== undefined) return ownGroup;
  ownGroup = null;
  try {
    const stat = readFileSync("/proc/self/stat", "utf8");
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    const pgrp = Number(fields[2]);
    if (Number.isSafeInteger(pgrp) && pgrp > 0) ownGroup = pgrp;
  } catch {
    try {
      const out = execFileSync("ps", ["-o", "pgid=", "-p", String(process.pid)], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 5000,
      });
      const pgid = Number(out.trim());
      if (Number.isSafeInteger(pgid) && pgid > 0) ownGroup = pgid;
    } catch {
      // Unknown: the pid checks below still hold.
    }
  }
  return ownGroup;
}

/**
 * Throws an InvariantError unless pgid names a group this process may target: a whole number above 1 that
 * is neither this process's group nor a group led by this process or its parent.
 */
export function assertForeignGroup(pgid: number): void {
  invariant(Number.isSafeInteger(pgid) && pgid > 1, `refusing to signal the process group ${pgid}`);
  invariant(
    pgid !== ownProcessGroup(),
    `refusing to signal the caller's own process group ${pgid}`,
  );
  invariant(pgid !== process.pid, `refusing to signal the group the caller leads (${pgid})`);
  invariant(
    pgid !== process.ppid,
    `refusing to signal the group the caller's parent leads (${pgid})`,
  );
}

type Probe = "alive" | "gone" | "foreign";

function probe(pgid: number): Probe {
  try {
    process.kill(-pgid, 0);
    return "alive";
  } catch (e) {
    return errorCode(e) === "EPERM" ? "foreign" : "gone";
  }
}

function send(pgid: number, sig: NodeJS.Signals): void {
  try {
    process.kill(-pgid, sig);
  } catch (e) {
    const code = errorCode(e);
    if (code !== "ESRCH" && code !== "EPERM") throw e;
  }
}

function waitGone(pgid: number, ms: number, clock: Clock): Promise<boolean> {
  const until = clock.now() + ms;
  return new Promise((resolve) => {
    const check = (): void => {
      if (probe(pgid) !== "alive") resolve(true);
      else if (clock.now() >= until) resolve(false);
      else clock.setTimeout(check, Math.min(GROUP_POLL_MS, Math.max(0, until - clock.now())));
    };
    check();
  });
}

/**
 * Stops a process group: TERM, up to graceMs for it to go, then KILL and up to KILL_WAIT_MS more. A group
 * that is already gone, or that this process may not signal, is left alone: `{ killed: false, escalated:
 * false }`. A pgid that is not a whole number above 1, or that is the caller's own group, throws an
 * InvariantError before anything is sent.
 */
export async function killGroup(pgid: number, o: KillGroupOptions): Promise<KillGroupOutcome> {
  assertForeignGroup(pgid);
  invariant(o.graceMs >= 0 && Number.isFinite(o.graceMs), `graceMs must be finite and >= 0`);
  if (probe(pgid) !== "alive") return { killed: false, escalated: false };
  send(pgid, "SIGTERM");
  send(pgid, "SIGCONT");
  if (await waitGone(pgid, o.graceMs, o.clock)) return { killed: true, escalated: false };
  send(pgid, "SIGKILL");
  return { killed: await waitGone(pgid, KILL_WAIT_MS, o.clock), escalated: true };
}
