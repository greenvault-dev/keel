// Device leases: exclusive use of one device by one holder, with an expiry, kept under the caller's
// stateDir so every session on the machine sees them. Each lease is a 0600 file changed only under a
// short file-lock mutex; a lease records its holder and start time and is released only by them.
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { type Clock, errorCode, systemClock } from "@keel-kit/base";
import { keySegment } from "@keel-kit/base/paths";
import {
  type DriveFailure,
  DriveFailures,
  type MachineConfig,
  needsOwnerFailure,
} from "@keel-kit/drive";
import {
  type Command,
  deviceAlias,
  deviceId,
  driveRoots,
  readMachineConfig,
} from "@keel-kit/drive/node";
import { acquire, systemProbe } from "@keel-kit/file-lock";
import { writeFileAtomicSync } from "@keel-kit/file-store";
import { err, invariant, ok, type Result } from "@keel-kit/result";
import { z } from "zod";
import { boundedExec, type Exec } from "./exec.ts";
import { type ProcFailure, ProcFailures } from "./failures.ts";
import { findOwnerPid, readProcs } from "./ps.ts";

/**
 * Who holds a device and until when (epoch ms). `ownerPid` is the process whose death ends the lease;
 * an `external` lease (a person, another machine) has none and ends only at `until`.
 */
export interface Lease {
  device: string;
  holder: string;
  reason: string;
  until: number;
  ownerPid?: number;
  external: boolean;
  /** When the holder took it (epoch ms); a renewal keeps it. With holder, it names this lease. */
  startedAt: number;
}

export interface LeaseOptions {
  /** Default systemClock(). */
  readonly clock?: Clock;
  /** Default file-lock's systemProbe().isAlive. */
  readonly isAlive?: (pid: number) => boolean;
}

const leaseSchema = z.object({
  device: z.string(),
  holder: z.string(),
  reason: z.string(),
  until: z.number(),
  ownerPid: z.number().int().positive().optional(),
  external: z.boolean(),
  startedAt: z.number(),
});

/** How long a lease call waits for the lease mutex, which is held for a read and a write, before `state_unreadable`. An estimate. */
export const LEASE_MUTEX_WAIT_MS = 500;
/** How often a waiting lease call tries the mutex again. An estimate. */
const MUTEX_POLL_MS = 10;
/** The longest lease: a year. A longer one could not be stored (its end would not be a safe integer). */
export const MAX_LEASE_MINUTES: number = 366 * 24 * 60;

function paths(device: string, stateDir: string): { file: string; mutex: string } {
  invariant(stateDir.startsWith("/"), "the lease store needs an absolute stateDir");
  const dir = join(stateDir, "leases");
  const seg = keySegment(device);
  return { file: join(dir, `${seg}.json`), mutex: join(dir, `${seg}.lock`) };
}

function read(file: string): Lease | undefined | "unreadable" {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    return errorCode(e) === "ENOENT" ? undefined : "unreadable";
  }
  try {
    const parsed = leaseSchema.safeParse(JSON.parse(text));
    if (!parsed.success) return "unreadable";
    const { ownerPid, ...rest } = parsed.data;
    return ownerPid === undefined ? rest : { ...rest, ownerPid };
  } catch {
    return "unreadable";
  }
}

/** A lease is current until `until`, and, unless external, while its owner process lives. */
function isCurrent(l: Lease, now: number, isAlive: (pid: number) => boolean): boolean {
  if (now >= l.until) return false;
  return l.external || l.ownerPid === undefined || isAlive(l.ownerPid);
}

/** Runs fn under the device's lease mutex; `state_unreadable` when the mutex stays busy or cannot be used. */
async function underMutex<V>(
  path: string,
  clock: Clock,
  fn: () => Result<V, ProcFailure>,
): Promise<Result<V, ProcFailure>> {
  const deadline = new AbortController();
  const cancel = clock.setTimeout(() => deadline.abort(), LEASE_MUTEX_WAIT_MS);
  let got: Awaited<ReturnType<typeof acquire>>;
  try {
    got = await acquire({
      path,
      liveness: { mode: "pid" },
      label: "lease",
      clock,
      pollMs: MUTEX_POLL_MS,
      signal: deadline.signal,
    });
  } finally {
    cancel();
  }
  if (!got.ok) {
    const why =
      got.error.kind === "aborted"
        ? `the lease store stayed busy for ${LEASE_MUTEX_WAIT_MS} ms`
        : "the lease store cannot be used";
    return err(ProcFailures.make("state_unreadable", why, {}, got.error));
  }
  const handle = got.value;
  try {
    return fn();
  } finally {
    handle.release();
  }
}

/**
 * Takes the device for minutes (at most MAX_LEASE_MINUTES). A current lease of another holder gives
 * `lease_held` with its holder and until, and is never overwritten; an expired lease, or one whose owner
 * died, is replaced. The same holder renews its lease (new until and reason, same startedAt). A lease that
 * is not external ends with its owner process: `ownerPid`, by default the session owner (findOwnerPid over
 * the process table, else this process). `state_unreadable` when the lease file cannot be read (it is left
 * as it is) or the lease store stays busy.
 */
export async function claimLease(o: {
  device: string;
  holder: string;
  minutes: number;
  reason: string;
  external?: boolean;
  /** For caller-bound leases, a matching holder alone cannot transfer ownership. */
  bindOwner?: boolean;
  /** The process whose death ends the lease; ignored for an external lease. Default: the session owner. */
  ownerPid?: number;
  stateDir: string;
  clock: Clock;
  isAlive?: (pid: number) => boolean;
  /** Runs ps to find the session owner. Default boundedExec over the system clock and PATH. */
  exec?: Exec;
}): Promise<Result<Lease, ProcFailure>> {
  invariant(
    Number.isFinite(o.minutes) && o.minutes > 0 && o.minutes <= MAX_LEASE_MINUTES,
    `a lease lasts a positive number of minutes, at most ${MAX_LEASE_MINUTES}`,
  );
  invariant(o.holder !== "", "a lease needs a holder");
  invariant(o.device !== "", "a lease needs a device name");
  const p = paths(o.device, o.stateDir);
  const isAlive = o.isAlive ?? systemProbe().isAlive;
  const external = o.external ?? false;
  const ownerPid = external ? undefined : (o.ownerPid ?? (await sessionOwner(o.exec, o.clock)));
  return underMutex(p.mutex, o.clock, () => {
    const now = o.clock.now();
    const found = read(p.file);
    if (found === "unreadable") {
      return err(ProcFailures.make("state_unreadable", `the lease of ${o.device} cannot be read`));
    }
    const live = found !== undefined && isCurrent(found, now, isAlive) ? found : undefined;
    if (
      live !== undefined &&
      (live.holder !== o.holder ||
        (o.bindOwner && (live.ownerPid !== ownerPid || live.external !== external)))
    ) {
      return err(
        ProcFailures.make("lease_held", `${o.device} is leased to ${live.holder}`, {
          holder: live.holder,
          until: live.until,
        }),
      );
    }
    const until = now + Math.ceil(o.minutes * 60_000);
    invariant(Number.isSafeInteger(until), "a lease ends at a whole epoch millisecond");
    const lease: Lease = {
      device: o.device,
      holder: o.holder,
      reason: o.reason,
      until,
      external,
      startedAt: live?.startedAt ?? now,
      ...(ownerPid === undefined ? {} : { ownerPid }),
    };
    const wrote = writeFileAtomicSync(p.file, JSON.stringify(lease));
    if (!wrote.ok) {
      return err(
        ProcFailures.make("state_unreadable", "the lease cannot be written", {}, wrote.error),
      );
    }
    return ok(lease);
  });
}

/** The process whose death ends a session started from here: the owner findOwnerPid names, else this process. */
async function sessionOwner(exec: Exec | undefined, clock: Clock): Promise<number> {
  const run = exec ?? boundedExec({ clock, env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin" } });
  return findOwnerPid(await readProcs(run), process.pid) ?? process.pid;
}

/** The current lease of the device, or undefined when there is none, it expired or its owner died. */
export async function currentLease(
  device: string,
  stateDir: string,
  o?: LeaseOptions,
): Promise<Lease | undefined> {
  const found = await currentOrUnreadable(device, stateDir, o);
  return found === "unreadable" ? undefined : found;
}

async function currentOrUnreadable(
  device: string,
  stateDir: string,
  o?: LeaseOptions,
): Promise<Lease | undefined | "unreadable"> {
  const clock = o?.clock ?? systemClock();
  const found = read(paths(device, stateDir).file);
  await Promise.resolve();
  if (found === undefined || found === "unreadable") return found;
  return isCurrent(found, clock.now(), o?.isAlive ?? systemProbe().isAlive) ? found : undefined;
}

/**
 * The lease `holder` must hold to use the device: `no_lease` when the device has no current lease,
 * `lease_held` when another holder has it, `state_unreadable` when its lease file cannot be read (the
 * device may be leased: wait, never use it).
 */
export async function requireLease(
  device: string,
  holder: string,
  stateDir: string,
  o?: LeaseOptions,
): Promise<Result<Lease, ProcFailure>> {
  const l = await currentOrUnreadable(device, stateDir, o);
  if (l === "unreadable") {
    return err(ProcFailures.make("state_unreadable", `the lease of ${device} cannot be read`));
  }
  if (l === undefined) return err(ProcFailures.make("no_lease", `${device} is not leased`));
  if (l.holder !== holder) {
    return err(
      ProcFailures.make("lease_held", `${device} is leased to ${l.holder}`, {
        holder: l.holder,
        until: l.until,
      }),
    );
  }
  return ok(l);
}

/**
 * Ends the lease l names (same holder and startedAt); any other lease of the device is left as it is, and
 * so is no lease at all. `state_unreadable` when the release could not be done: the lease file cannot be
 * read or removed, or the lease store stays busy; the lease may then still stand.
 */
export async function releaseLease(
  l: Lease,
  stateDir: string,
  o?: LeaseOptions,
): Promise<Result<void, ProcFailure>> {
  const p = paths(l.device, stateDir);
  return underMutex(p.mutex, o?.clock ?? systemClock(), () => {
    const found = read(p.file);
    if (found === "unreadable") {
      return err(ProcFailures.make("state_unreadable", `the lease of ${l.device} cannot be read`));
    }
    if (found !== undefined && found.holder === l.holder && found.startedAt === l.startedAt) {
      try {
        rmSync(p.file, { force: true });
      } catch (e) {
        return err(
          ProcFailures.make(
            "state_unreadable",
            `the lease of ${l.device} cannot be removed`,
            {},
            e,
          ),
        );
      }
    }
    return ok(undefined);
  });
}

/** Identity shared by the client and device adapters. Bind a logical holder to its session process. */
export async function leaseCaller(env: Record<string, string>): Promise<LeaseCaller> {
  const ownerPid =
    findOwnerPid(await readProcs(boundedExec({ clock: systemClock(), env })), process.pid, {
      ownerNames: ["claude", "codex"],
    }) ?? process.ppid;
  return { ownerPid, holder: env["KEEL_DRIVE_HOLDER"] || "pid-" + String(ownerPid) };
}

export interface LeaseCaller {
  ownerPid: number;
  holder: string;
}
export interface LeaseAccess {
  lease: Lease;
  stateDir: string;
}
export interface CommandLease extends LeaseAccess {
  config: MachineConfig;
  alias: string;
}

export function consentRequired(): Result<never, DriveFailure> {
  return err(
    needsOwnerFailure(
      "consent-required",
      "A current device lease is required.",
      "Choose --device ALIAS and claim it with drive claim ALIAS --minutes N --reason TEXT.",
    ),
  );
}

/** A matching caller may renew a lease. A new claim does not revive an old session. */
export async function authorizeLease({
  lease,
  stateDir,
}: LeaseAccess): Promise<Result<Lease, DriveFailure>> {
  if (!lease?.device || !stateDir) return consentRequired();
  const live = await currentLease(lease.device, stateDir);
  if (live?.external)
    return err(
      DriveFailures.make("RUNNER_SHARED", "External lease active", { hint: "Wait for handback." }),
    );
  if (
    !live ||
    lease.external ||
    !live.ownerPid ||
    live.ownerPid !== lease.ownerPid ||
    live.holder !== lease.holder ||
    live.startedAt !== lease.startedAt ||
    live.device !== lease.device
  )
    return consentRequired();
  return ok(live);
}

/** Resolve the same alias and caller in the CLI and its supervised device adapters. */
export async function commandLease(
  c: Command,
  env: Record<string, string>,
  caller: LeaseCaller,
): Promise<Result<CommandLease, DriveFailure>> {
  const { paths: roots, stateDir } = driveRoots(env);
  const config = readMachineConfig(roots);
  if (!config.ok) return config;
  const alias = deviceAlias(c, env);
  const device = deviceId(config.value, alias);
  if (!alias || !device) return consentRequired();
  const lease = await currentLease(device, stateDir);
  if (!lease || lease.device !== device) return consentRequired();
  if (!lease.external && lease.holder !== caller.holder)
    return err(
      DriveFailures.make("LEASE_HELD", "Another holder owns the lease", {
        hint: "Wait for handback.",
      }),
    );
  const permit = await authorizeLease({
    lease: { ...lease, holder: caller.holder, ownerPid: caller.ownerPid },
    stateDir,
  });
  return permit.ok ? ok({ alias, config: config.value, stateDir, lease: permit.value }) : permit;
}
