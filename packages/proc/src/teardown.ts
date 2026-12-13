// Teardown as a pure plan and an executor. teardownPlan decides, from a record and what runs now, what
// to stop, keep or hand over; executePlan carries it out so that one failed action never stops the rest,
// and saves the record with exactly the claims that failed, for a retry. Nothing is ever matched by a
// pattern: a process is stopped only by its recorded pid, pgid and argv signature.
import { lstatSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, normalize, resolve, sep } from "node:path";
import { type Clock, errorCode, systemClock, withTimeout } from "@keel-kit/base";
import type { TeardownItem, TeardownOutcome, TeardownReport } from "@keel-kit/drive";
import { type LockFailure, type Released, releaseByToken } from "@keel-kit/file-lock";
import { type Logger, noopLogger } from "@keel-kit/log";
import { assertNever, invariant, type Result } from "@keel-kit/result";
import {
  argvSig,
  type Claim,
  claimKey,
  claimWhat,
  DEFAULT_TTL_MS,
  type DirClaim,
  type LockClaim,
  type OwnedRecord,
  type ProcessClaim,
  type ResourceClaim,
} from "./claims.ts";
import { boundedExec, DEFAULT_GRACE_MS, type Exec } from "./exec.ts";
import type { Holders } from "./holders.ts";
import { type KillGroupOptions, type KillGroupOutcome, killGroup } from "./kill.ts";
import { type Proc, readProcs } from "./ps.ts";
import type { StopperRegistry } from "./stopper.ts";

/**
 * One step of a teardown. `what` names the claim for reports and logs. `keep` leaves a claim alone for
 * good (adopted, or a pid now running something else); `unverified` leaves it for a retry because what
 * runs could not be read; `hand-over` leaves a shared resource to the sessions that still hold it. The
 * plan always ends with one `save-record`.
 */
export type TeardownAction<T extends string> =
  | { kind: "kill-group"; what: string; claim: ProcessClaim }
  | { kind: "stop-resource"; what: string; session: string; claim: ResourceClaim<T> }
  | {
      kind: "hand-over";
      what: string;
      session: string;
      claim: ResourceClaim<T>;
      to: readonly string[];
    }
  | { kind: "release-lock"; what: string; claim: LockClaim }
  | { kind: "remove-dir"; what: string; claim: DirClaim }
  | { kind: "keep"; what: string; reason: string; session: string; claim: Claim<T> }
  | { kind: "already-gone"; what: string; claim: Claim<T> }
  | { kind: "unverified"; what: string; reason: string; claim: Claim<T> }
  | { kind: "save-record"; record: OwnedRecord<T> };

/** What executePlan acts through. nodeTeardownDeps builds the real set; ./testing/teardown records one. */
export interface TeardownDeps<T extends string> {
  readonly stoppers: Pick<StopperRegistry<T>, "get">;
  readonly killGroup: (pgid: number, o: KillGroupOptions) => Promise<KillGroupOutcome>;
  /** file-lock's releaseByToken. */
  readonly releaseLock: (
    path: string,
    token: string,
  ) => Result<Released, LockFailure> | Promise<Result<Released, LockFailure>>;
  /** Removes a directory tree; "gone" when nothing was there. */
  readonly removeDir: (path: string) => Promise<"removed" | "gone">;
  /** Stores the record left after a teardown, or removes it when undefined (nothing left to retry). */
  readonly saveRecord: (r: OwnedRecord<T> | undefined) => Promise<void>;
  /** The process-table supplier. */
  readonly procs: () => Promise<Proc[]>;
  /**
   * The machine-wide holder records. When given, every resource step drops the session's own hold and,
   * just before a stop, checks again for other holders, so two sessions stopping at once never both keep
   * nor stop a resource the other still holds.
   */
  readonly holders?: Holders<T>;
  /** How long a group has after TERM before KILL. */
  readonly graceMs: number;
  /** The bound on any one step (a Stopper that hangs fails after it). */
  readonly stepTimeoutMs: number;
  readonly clock: Clock;
  readonly logger: Logger;
}

/** The bound on one teardown step when the deps name none. An estimate: a simulator shutdown takes seconds. */
export const STEP_TIMEOUT_MS = 30_000;

const resourceOrder: Record<Claim<string>["kind"], number> = {
  process: 0,
  resource: 1,
  lock: 2,
  dir: 3,
};

/**
 * The teardown of one record: processes first (they use the rest), then resources, locks and
 * directories, and the record last. A process is killed only when its pid still runs the recorded argv, or,
 * when the leader is gone, while members of its group still run; an empty process table means it could not
 * be read, and every process claim waits (`unverified`). A
 * resource the session did not start is kept; one another session holds is handed over.
 */
export function teardownPlan<T extends string>(
  r: OwnedRecord<T>,
  live: { procs: Proc[]; otherHolders(t: T, id: string): string[] },
): TeardownAction<T>[] {
  const byPid = new Map(live.procs.map((p) => [p.pid, p]));
  const plan: TeardownAction<T>[] = [];
  const claims = r.claims
    .map((claim, i) => ({ claim, i }))
    .toSorted((a, b) => resourceOrder[a.claim.kind] - resourceOrder[b.claim.kind] || a.i - b.i);
  for (const { claim } of claims) {
    const what = claimWhat(claim);
    switch (claim.kind) {
      case "process": {
        const proc = byPid.get(claim.pid);
        if (live.procs.length === 0) {
          plan.push({
            kind: "unverified",
            what,
            reason: "the process table could not be read",
            claim,
          });
        } else if (proc === undefined) {
          // The leader is gone, but its group may live on (a shell that backgrounded a server and exited).
          // While any member runs, the group id cannot be reused, so the members are still ours.
          const groupLives =
            claim.pgid === claim.pid &&
            !byPid.has(claim.pgid) &&
            live.procs.some((p) => p.pgid === claim.pgid);
          plan.push(
            groupLives
              ? { kind: "kill-group", what, claim }
              : { kind: "already-gone", what, claim },
          );
        } else if (argvSig(proc.cmd) !== claim.argvSig || claim.pgid !== claim.pid) {
          const reason =
            claim.pgid === claim.pid ? "the pid runs another command now" : "not a group leader";
          plan.push({ kind: "keep", what, reason, session: r.session, claim });
        } else {
          plan.push({ kind: "kill-group", what, claim });
        }
        break;
      }
      case "resource": {
        if (!claim.startedByUs) {
          plan.push({ kind: "keep", what, reason: "adopted", session: r.session, claim });
          break;
        }
        const to = live.otherHolders(claim.type, claim.id).filter((s) => s !== r.session);
        plan.push(
          to.length > 0
            ? { kind: "hand-over", what, session: r.session, claim, to }
            : { kind: "stop-resource", what, session: r.session, claim },
        );
        break;
      }
      case "lock":
        plan.push({ kind: "release-lock", what, claim });
        break;
      case "dir":
        plan.push({ kind: "remove-dir", what, claim });
        break;
    }
  }
  plan.push({ kind: "save-record", record: r });
  return plan;
}

/**
 * The teardown of every record whose owner is dead and that is not kept. With no process table (an
 * empty list) nothing counts as dead. The plans pass no other holders: executePlan checks holders itself
 * when its deps carry them, so a resource another session holds still survives.
 */
export function findOrphans<T extends string>(
  records: OwnedRecord<T>[],
  procs: Proc[],
): TeardownAction<T>[] {
  if (procs.length === 0) return [];
  const alive = new Set(procs.map((p) => p.pid));
  return records
    .filter((r) => !r.keep && !alive.has(r.ownerPid))
    .flatMap((r) => teardownPlan(r, { procs, otherHolders: () => [] }));
}

/**
 * One watchdog tick: `wait` while the record cannot be read, `exit` once it is gone (stopped or
 * replaced), `teardown` when the owner died or the session sat idle past its TTL. A kept session waits
 * for an explicit stop.
 */
export function watchdogVerdict(i: {
  record?: OwnedRecord<string>;
  ownerAlive: boolean;
  now: number;
  unreadable: boolean;
}): "wait" | "teardown" | "exit" {
  if (i.unreadable) return "wait";
  if (i.record === undefined) return "exit";
  if (i.record.keep) return "wait";
  if (!i.ownerAlive) return "teardown";
  return i.now - i.record.lastTouch > i.record.ttlMs ? "teardown" : "wait";
}

type StepOutcome = { outcome: TeardownOutcome; reason?: string };

const FAILED_STEP = (reason: string): StepOutcome => ({ outcome: "failed", reason });

async function runStep<T extends string>(
  a: Exclude<TeardownAction<T>, { kind: "save-record" }>,
  deps: TeardownDeps<T>,
  failedSoFar: boolean,
): Promise<StepOutcome> {
  switch (a.kind) {
    case "keep":
      if (a.claim.kind === "resource")
        await deps.holders?.drop(a.claim.type, a.claim.id, a.session);
      return { outcome: "kept", reason: a.reason };
    case "already-gone":
      return { outcome: "already-gone" };
    case "unverified":
      return FAILED_STEP(a.reason);
    case "kill-group": {
      const r = await deps.killGroup(a.claim.pgid, { graceMs: deps.graceMs, clock: deps.clock });
      if (r.killed) return { outcome: "stopped" };
      return r.escalated ? FAILED_STEP("still running after KILL") : { outcome: "already-gone" };
    }
    case "hand-over":
    case "stop-resource": {
      const { type, id } = a.claim;
      if (deps.holders !== undefined) {
        await deps.holders.drop(type, id, a.session);
        const others = await deps.holders.others(type, id, a.session);
        if (others.length > 0) return { outcome: "kept", reason: `held by ${others.join(", ")}` };
      } else if (a.kind === "hand-over") {
        return { outcome: "kept", reason: `held by ${a.to.join(", ")}` };
      }
      const stopper = deps.stoppers.get(type);
      if (stopper === undefined) return FAILED_STEP(`no stopper for ${type}`);
      await stopper.stop(id);
      return (await stopper.isGone(id))
        ? { outcome: "stopped" }
        : FAILED_STEP("still running after stop");
    }
    case "release-lock": {
      const r = await deps.releaseLock(a.claim.path, a.claim.token);
      if (r.ok) return { outcome: r.value === "gone" ? "already-gone" : "stopped" };
      // Kept only when another token holds it; a contended result without a holder could not tell, and the
      // claim stays for a retry.
      if (r.error.kind === "contended" && r.error.holder !== undefined)
        return { outcome: "kept", reason: "held by another holder now" };
      return FAILED_STEP(r.error.message);
    }
    case "remove-dir": {
      if (a.claim.keepOnFailure && failedSoFar) {
        return FAILED_STEP("kept for inspection after a failed teardown");
      }
      return {
        outcome: (await deps.removeDir(a.claim.path)) === "gone" ? "already-gone" : "stopped",
      };
    }
    default:
      return assertNever(a, "TeardownAction");
  }
}

/**
 * Carries out a plan in order. Each step is bounded by deps.stepTimeoutMs and caught: a step that fails
 * or throws is reported `failed` and its claim kept in the saved record, and the next step runs anyway.
 * `complete` is false when any step failed, the record save included.
 */
export async function executePlan<T extends string>(
  plan: TeardownAction<T>[],
  deps: TeardownDeps<T>,
): Promise<TeardownReport> {
  const items: TeardownItem[] = [];
  const failedKeys = new Set<string>();
  for (const a of plan) {
    if (a.kind === "save-record") {
      const left = a.record.claims.filter((c) => failedKeys.has(claimKey(c)));
      try {
        await deps.saveRecord(left.length === 0 ? undefined : { ...a.record, claims: left });
      } catch (e) {
        deps.logger.error("proc.teardown.save_failed", { session: a.record.session, err: e });
        items.push({ what: `record ${a.record.session}`, outcome: "failed", reason: messageOf(e) });
      }
      failedKeys.clear();
      continue;
    }
    let step: StepOutcome;
    try {
      const timed = await withTimeout(runStep(a, deps, failedKeys.size > 0), deps.stepTimeoutMs, {
        clock: deps.clock,
      });
      step = timed.ok ? timed.value : FAILED_STEP(`no answer within ${deps.stepTimeoutMs} ms`);
    } catch (e) {
      step = FAILED_STEP(messageOf(e));
    }
    if (step.outcome === "failed") {
      failedKeys.add(claimKey(a.claim));
      deps.logger.warn("proc.teardown.step_failed", { what: a.what, reason: step.reason });
    } else {
      deps.logger.debug("proc.teardown.step", { what: a.what, outcome: step.outcome });
    }
    items.push({
      what: a.what,
      outcome: step.outcome,
      ...(step.reason === undefined ? {} : { reason: step.reason }),
    });
  }
  return { items, complete: items.every((i) => i.outcome !== "failed") };
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** The temporary folders that are never removed whole, beside the one os.tmpdir() names. */
const SYSTEM_TEMP_DIRS: readonly string[] = ["/tmp", "/var/tmp", "/dev/shm"];

/** The path with every link resolved; for a path that does not exist, its deepest existing ancestor's. */
function realLocation(path: string): string {
  const rest: string[] = [];
  let at = path;
  for (;;) {
    try {
      return join(realpathSync.native(at), ...rest);
    } catch (e) {
      const parent = dirname(at);
      if (parent === at || errorCode(e) !== "ENOENT") return path;
      rest.unshift(basename(at));
      at = parent;
    }
  }
}

/** Where removing `path` takes effect: its parent with links resolved, then its own name (rm removes a link). */
function removalLocation(path: string): string {
  const parent = dirname(path);
  return parent === path ? path : join(realLocation(parent), basename(path));
}

/** Both spellings of each directory that must never be removed or have an ancestor removed. */
function protectedDirs(): Set<string> {
  const out = new Set<string>();
  for (const d of [homedir(), tmpdir(), ...SYSTEM_TEMP_DIRS]) {
    const lexical = resolve(d);
    out.add(lexical);
    out.add(realLocation(lexical));
  }
  return out;
}

function refusal(path: string, guarded: Set<string>, homes: readonly string[]): string | undefined {
  const parts = path.split(sep).filter((s) => s !== "");
  if (parts.length < 2) return "the root or a direct child of it";
  for (const d of guarded) {
    if (d === path || d.startsWith(`${path}${sep}`)) {
      return d === path
        ? "the home directory or a temporary folder"
        : `an ancestor of ${d}, the home directory or a temporary folder`;
    }
  }
  if (homes.includes(dirname(path))) return "a direct child of the home directory";
  if (parts.length === 2 && !guarded.has(dirname(path))) {
    return "a system directory two levels below the root, outside the temporary folders";
  }
  return undefined;
}

/**
 * Refuses to remove a path that is not absolute and normalized, or that, as written or with its links
 * resolved, is the root or a child of it, a directory two levels down outside the temporary folders (such
 * as /usr/local), the home directory, the temporary folders (os.tmpdir(), /tmp, /var/tmp, /dev/shm) or an
 * ancestor of one, or a direct child of the home directory: a damaged record must not become `rm -rf ~`.
 */
export function assertRemovableDir(path: string): void {
  invariant(
    isAbsolute(path) && normalize(path) === path && (path === sep || !path.endsWith(sep)),
    `refusing to remove ${path}: a dir claim names an absolute, normalized path without a trailing separator`,
  );
  const guarded = protectedDirs();
  const home = resolve(homedir());
  const homes = [home, realLocation(home)];
  const real = removalLocation(path);
  const why =
    refusal(path, guarded, homes) ?? (real === path ? undefined : refusal(real, guarded, homes));
  invariant(
    why === undefined,
    `refusing to remove ${path}${real === path ? "" : ` (${real})`}: ${why ?? ""}`,
  );
}

/** Removes a claimed directory tree; never follows a symlink at the top (it removes the link). */
export async function removeClaimedDir(path: string): Promise<"removed" | "gone"> {
  assertRemovableDir(path);
  try {
    lstatSync(path);
  } catch (e) {
    if (errorCode(e) === "ENOENT") return "gone";
    throw e;
  }
  rmSync(path, { recursive: true, force: true });
  await Promise.resolve();
  return "removed";
}

export interface NodeTeardownOptions<T extends string> {
  readonly stoppers: Pick<StopperRegistry<T>, "get">;
  readonly saveRecord: (r: OwnedRecord<T> | undefined) => Promise<void>;
  readonly holders?: Holders<T>;
  /** Runs ps. Default boundedExec over the system clock and PATH. */
  readonly exec?: Exec;
  readonly clock?: Clock;
  readonly logger?: Logger;
  /** Default DEFAULT_GRACE_MS. */
  readonly graceMs?: number;
  /** Default STEP_TIMEOUT_MS. */
  readonly stepTimeoutMs?: number;
}

/** The real TeardownDeps: killGroup, file-lock's releaseByToken, rm, and ps through exec. */
export function nodeTeardownDeps<T extends string>(o: NodeTeardownOptions<T>): TeardownDeps<T> {
  const clock = o.clock ?? systemClock();
  const exec =
    o.exec ?? boundedExec({ clock, env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin" } });
  return {
    stoppers: o.stoppers,
    killGroup,
    releaseLock: (path, token) => releaseByToken(path, token, { clock }),
    removeDir: removeClaimedDir,
    saveRecord: o.saveRecord,
    procs: () => readProcs(exec),
    ...(o.holders === undefined ? {} : { holders: o.holders }),
    graceMs: o.graceMs ?? DEFAULT_GRACE_MS,
    stepTimeoutMs: o.stepTimeoutMs ?? STEP_TIMEOUT_MS,
    clock,
    logger: o.logger ?? noopLogger,
  };
}

export interface InProcessOwner<T extends string> {
  /**
   * Adds a claim (a second claim with the same key replaces the first). A resource claim records the hold.
   * A dir claim that teardown would refuse to remove (see assertRemovableDir) throws an InvariantError.
   */
  claim(c: Claim<T>): void;
  /**
   * Tears down everything claimed so far. Claims whose step failed stay for the next call; calls made
   * while one runs share it.
   */
  cleanup(): Promise<TeardownReport>;
}

export interface InProcessOwnerOptions {
  /** The session name in holder records and reports. Default `in-process-<pid>`. */
  readonly session?: string;
}

/**
 * The lighter owner for one-shots: the record lives in this process and cleanup runs here, so it covers
 * only what this process lives to clean up. Long sessions use the Supervisor.
 */
export function inProcessOwner<T extends string>(
  deps: TeardownDeps<T>,
  o?: InProcessOwnerOptions,
): InProcessOwner<T> {
  const now = deps.clock.now();
  let record: OwnedRecord<T> = {
    session: o?.session ?? `in-process-${process.pid}`,
    ownerPid: process.pid,
    startedAt: now,
    lastTouch: now,
    ttlMs: DEFAULT_TTL_MS,
    keep: false,
    claims: [],
  };
  const holds: Promise<void>[] = [];
  let running: Promise<TeardownReport> | undefined;
  return {
    claim(c) {
      // Refused now, not at teardown, where the refusal would leave the cleanup incomplete.
      if (c.kind === "dir") assertRemovableDir(c.path);
      if (c.kind === "resource") {
        invariant(
          deps.stoppers.get(c.type) !== undefined,
          `no stopper for the resource type ${c.type}: pass one to createStopperRegistry`,
        );
      }
      const key = claimKey(c);
      record = { ...record, claims: [...record.claims.filter((x) => claimKey(x) !== key), c] };
      if (c.kind === "resource" && deps.holders !== undefined) {
        holds.push(
          deps.holders
            .add(c.type, c.id, { session: record.session, pid: process.pid })
            .catch((e) => {
              deps.logger.error("proc.owner.hold_failed", { what: claimWhat(c), err: e });
            }),
        );
      }
    },
    cleanup() {
      running ??= (async () => {
        try {
          await Promise.all(holds.splice(0));
          const procs = await deps.procs();
          const others = new Map<string, string[]>();
          if (deps.holders !== undefined) {
            for (const c of record.claims) {
              if (c.kind !== "resource") continue;
              others.set(claimKey(c), await deps.holders.others(c.type, c.id, record.session));
            }
          }
          const plan = teardownPlan(record, {
            procs,
            otherHolders: (type, id) =>
              others.get(claimKey({ kind: "resource", type, id, startedByUs: true })) ?? [],
          });
          const before = record;
          const report = await executePlan(plan, {
            ...deps,
            saveRecord: async (left) => {
              // Claims made while the teardown ran were not in its plan; they stay.
              const added = record.claims.filter((c) => !before.claims.includes(c));
              record = { ...record, claims: [...(left?.claims ?? []), ...added] };
              await deps.saveRecord(left);
            },
          });
          return report;
        } finally {
          running = undefined;
        }
      })();
      return running;
    },
  };
}
