// The lock: a directory made by mkdir, a holder record inside it, a reclaim mutex beside it. Every file
// system condition comes back as a Result; only a malformed option throws, as an InvariantError.
import {
  closeSync,
  fstatSync,
  ftruncateSync,
  futimesSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import {
  type Cancel,
  type Clock,
  errorCode,
  every,
  type Random,
  randomToken,
  sleep,
  systemClock,
  systemRandom,
} from "@keel-kit/base";
import { pathErrno } from "@keel-kit/base/paths";
import { type Logger, noopLogger } from "@keel-kit/log";
import { err, invariant, ok, type Result } from "@keel-kit/result";
import { type LockFailure, LockFailures } from "./failures.ts";
import {
  describeHolder,
  HOLDER_FILE,
  holderInfo,
  type LockHolder,
  type LockHolderInfo,
  parseHolder,
  readHolder,
} from "./holder.ts";
import { judge, type Liveness, type Observation, type Verdict } from "./judge.ts";
import { lockLabel } from "./label.ts";
import { type Probe, systemProbe } from "./probe.ts";
import { type Ticket, takeTicket } from "./queue.ts";

export interface LockOptions {
  /** The lock directory. Absolute; its parent is created 0700 when missing. */
  readonly path: string;
  readonly liveness: Liveness;
  /**
   * What is locked, for "waiting on" messages, such as `build of target-a`. Recorded through `lockLabel`:
   * line breaks become `; `, a URL becomes `[url]` and a credential shape `[redacted]`.
   */
  readonly label?: string;
  /** How long a lock directory without a readable record counts as mid-acquire. Default 10_000. */
  readonly orphanAfterMs?: number;
  /** Default: kill(pid, 0); EPERM counts as alive. */
  readonly isAlive?: (pid: number) => boolean;
  /** Defaults: os.hostname, process.pid and an instanceId minted once per process. */
  readonly host?: string;
  readonly pid?: number;
  readonly instanceId?: string;
  /** Judges age, stamps records and heartbeats. Default: the system clock. */
  readonly clock?: Clock;
  /**
   * The clock the auto heartbeat is scheduled on. Default: `systemClock({ unref: true })`, so the beat never
   * holds a process open, whatever `clock` is. Tests pass their fake clock here to drive the beat.
   */
  readonly heartbeatClock?: Clock;
  /** Mints tokens. Default: the system random source. */
  readonly random?: Random;
  readonly logger?: Logger;
  /** Test seam: called inside the reclaim mutex, after the re-read and before the stale lock moves aside. */
  readonly beforeReclaim?: () => void;
}

export interface AcquireOptions extends LockOptions {
  /** How often a waiter tries again. Default 250. */
  readonly pollMs?: number;
  /**
   * `arrival` serves waiters first come, first served, among callers that all ask for it; a caller that does
   * not, and `tryAcquire`, can still take a free lock ahead of them. Default `any`: whoever polls first.
   */
  readonly order?: "any" | "arrival";
  /** Ends the wait with `aborted`. There is no wait timeout: abort the signal instead. */
  readonly signal?: AbortSignal;
  /**
   * Called on the first refusal and whenever the holder changes; undefined while its record is unreadable.
   * The holder comes without its token, so it can be logged as it is.
   */
  readonly onWait?: (holder: LockHolderInfo | undefined) => void;
}

/** A held lock. Every method is synchronous and never throws. */
export interface LockHandle {
  readonly token: string;
  /** The record as last written by this handle. */
  readonly holder: LockHolder;
  /** True once the record at the path no longer carries this handle's token (reclaimed or removed). */
  readonly lost: boolean;
  /** Moves the record's mtime to now; false once lost or released, or when the touch failed. */
  heartbeat(): boolean;
  /** Records a child that keeps the lock alive after this process dies. A no-op once lost or released. */
  setChild(pid: number): void;
  /** Removes the lock if it is still this handle's; safe in an exit handler. Idempotent. */
  release(): void;
}

const DEFAULT_ORPHAN_AFTER_MS = 10_000;
const DEFAULT_POLL_MS = 250;
// A waiter in arrival order that misses this many polls in a row, and orphanAfterMs, loses its place.
const MISSED_POLLS = 10;
const TOKEN_BYTES = 16;
// A pass that finds the lock gone or reclaims it tries mkdir again; a third loss is reported as contended.
const PASSES = 3;
// How often release and setChild try for a reclaim mutex another process holds. Its holder keeps it for a
// handful of file-system calls, so a short run of attempts outlasts it; past that the caller falls back.
const MUTEX_TRIES = 100;

/** What every step on a lock path needs: the path, its reclaim mutex, the clock that ages it, the logger. */
interface Site {
  readonly path: string;
  readonly orphanAfterMs: number;
  readonly clock: Clock;
  /** The reclaim mutex `<path>.reclaim`: whoever moves or rewrites a held lock holds it. */
  readonly mutex: string;
  readonly logger: Logger;
}

interface Ctx extends Site {
  readonly liveness: Liveness;
  readonly label: string | undefined;
  readonly self: Probe;
  readonly beatClock: Clock;
  readonly random: Random;
  readonly beforeReclaim: (() => void) | undefined;
}

function positive(ms: number): boolean {
  return Number.isFinite(ms) && ms > 0;
}

/** The site of a lock path, with the defaults every entry point shares. */
function site(o: {
  readonly path: string;
  readonly orphanAfterMs?: number | undefined;
  readonly clock?: Clock | undefined;
  readonly logger?: Logger | undefined;
}): Site {
  invariant(isAbsolute(o.path), "the lock path must be absolute");
  invariant(
    o.orphanAfterMs === undefined || positive(o.orphanAfterMs),
    "orphanAfterMs must be a positive, finite number",
  );
  return {
    path: o.path,
    orphanAfterMs: o.orphanAfterMs ?? DEFAULT_ORPHAN_AFTER_MS,
    clock: o.clock ?? systemClock(),
    mutex: `${o.path}.reclaim`,
    logger: o.logger ?? noopLogger,
  };
}

function resolve(o: LockOptions): Ctx {
  const base = site(o);
  const l = o.liveness;
  if (l.mode === "progress") {
    invariant(positive(l.staleAfterMs), "staleAfterMs must be a positive, finite number");
    invariant(
      l.autoHeartbeatMs === undefined ||
        (positive(l.autoHeartbeatMs) && l.autoHeartbeatMs < l.staleAfterMs),
      "autoHeartbeatMs must be positive and shorter than staleAfterMs",
    );
  }
  invariant(
    o.pid === undefined || (Number.isSafeInteger(o.pid) && o.pid > 0),
    "pid must be a positive whole number",
  );
  invariant(o.host === undefined || o.host !== "", "host must not be empty");
  invariant(o.instanceId === undefined || o.instanceId !== "", "instanceId must not be empty");
  const given =
    o.host !== undefined &&
    o.pid !== undefined &&
    o.instanceId !== undefined &&
    o.isAlive !== undefined;
  const sys = given ? undefined : systemProbe();
  const self: Probe = {
    host: o.host ?? sys?.host ?? "",
    pid: o.pid ?? sys?.pid ?? 0,
    instanceId: o.instanceId ?? sys?.instanceId ?? "",
    isAlive: o.isAlive ?? sys?.isAlive ?? (() => true),
  };
  return {
    ...base,
    liveness: l,
    label: o.label === undefined ? undefined : lockLabel(o.label),
    self,
    beatClock: o.heartbeatClock ?? systemClock({ unref: true }),
    random: o.random ?? systemRandom,
    beforeReclaim: o.beforeReclaim,
  };
}

// ---------------------------------------------------------------------------------------------------
// File-system steps. Each returns a value; none throws.

/** What was found at the lock path, with the identities the re-read compares. */
interface Seen extends Observation {
  readonly dirIno: number;
}

type Found = Result<Seen | undefined, LockFailure>;

/** File times have sub-millisecond noise after a round trip; the lock reasons in whole milliseconds. */
function wholeMs(mtimeMs: number): number {
  return Math.round(mtimeMs);
}

function unusable(ctx: Site, path: string, e: unknown): Result<never, LockFailure> {
  const errno = errorCode(e) === "EEXIST" ? "ENOTDIR" : pathErrno(e);
  ctx.logger.warn("file_lock.unusable", { path, errno, err: e });
  return err(
    LockFailures.make(
      "unusable",
      `the lock at ${path} cannot be used (${errno})`,
      { path, errno },
      e,
    ),
  );
}

/**
 * The token of the holder each contended failure was made for, so acquire can tell a new holder from the
 * same one. Kept beside the failure, never in it: the token alone releases the lock.
 */
const contendedTokens = new WeakMap<LockFailure, string>();

function contended(holder: LockHolder | undefined): Result<never, LockFailure> {
  const who =
    holder === undefined ? "a holder whose record is not readable" : describeHolder(holder);
  const failure = LockFailures.make(
    "contended",
    `the lock is held by ${who}`,
    holder === undefined ? {} : { holder: holderInfo(holder) },
  );
  if (holder !== undefined) contendedTokens.set(failure, holder.token);
  return err(failure);
}

/** Reads the lock directory and its record; undefined when the directory is gone. */
function observe(ctx: Site, path: string): Found {
  let dir: ReturnType<typeof lstatSync>;
  try {
    dir = lstatSync(path);
  } catch (e) {
    return errorCode(e) === "ENOENT" ? ok(undefined) : unusable(ctx, path, e);
  }
  if (!dir.isDirectory()) {
    return unusable(ctx, path, { code: "ENOTDIR" });
  }
  const base = { dirMtimeMs: wholeMs(dir.mtimeMs), dirIno: dir.ino };
  let fd: number | undefined;
  try {
    fd = openSync(join(path, HOLDER_FILE), "r");
    const holder = parseHolder(readFileSync(fd, "utf8"));
    const holderMtimeMs = wholeMs(fstatSync(fd).mtimeMs);
    return ok(
      holder === undefined ? { ...base, holderMtimeMs } : { ...base, holder, holderMtimeMs },
    );
  } catch (e) {
    // A record that is absent (mid-acquire) or not a file is the record's own state: the precedence
    // table judges the directory's age. Any other error is this reader's failure, not a missing record;
    // judging on it would reclaim a live lock.
    const code = errorCode(e);
    return code === "ENOENT" || code === "EISDIR" ? ok(base) : unusable(ctx, path, e);
  } finally {
    if (fd !== undefined) closeQuietly(fd);
  }
}

function closeQuietly(fd: number): void {
  try {
    closeSync(fd);
  } catch {
    // Nothing to do: the descriptor is gone either way.
  }
}

/** True when two observations are the same lock in the same state: same directory, record and heartbeat. */
function unchanged(a: Seen, b: Seen): boolean {
  return (
    a.dirIno === b.dirIno &&
    a.holder?.token === b.holder?.token &&
    a.holderMtimeMs === b.holderMtimeMs &&
    (a.holder !== undefined || a.dirMtimeMs === b.dirMtimeMs)
  );
}

let tmpSeq = 0;

/**
 * Writes the record by temp file plus rename, at 0600, with its mtime set to now before it appears.
 * Returns what the file system threw, or undefined once the record is in place.
 */
function writeHolder(dir: string, holder: LockHolder, now: number): { error: unknown } | undefined {
  tmpSeq += 1;
  const tmp = join(dir, `${HOLDER_FILE}.${holder.token}.${String(tmpSeq)}.tmp`);
  let fd: number | undefined;
  try {
    fd = openSync(tmp, "wx", 0o600);
    writeFileSync(fd, `${JSON.stringify(holder)}\n`);
    const at = new Date(now);
    futimesSync(fd, at, at);
    closeSync(fd);
    fd = undefined;
    renameSync(tmp, join(dir, HOLDER_FILE));
    return undefined;
  } catch (e) {
    if (fd !== undefined) closeQuietly(fd);
    try {
      rmSync(tmp, { force: true });
    } catch {
      // The temp file is left inside the lock directory and goes with it.
    }
    return { error: e };
  }
}

/** Creates the lock directory and its record: the holder when created, undefined when it already exists. */
function create(ctx: Ctx, token: string): Result<LockHolder | undefined, LockFailure> {
  const { path } = ctx;
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  } catch (e) {
    return unusable(ctx, path, e);
  }
  try {
    mkdirSync(path, { mode: 0o700 });
  } catch (e) {
    return errorCode(e) === "EEXIST" ? ok(undefined) : unusable(ctx, path, e);
  }
  const now = ctx.clock.now();
  const holder: LockHolder = {
    pid: ctx.self.pid,
    host: ctx.self.host,
    instanceId: ctx.self.instanceId,
    startedAt: now,
    token,
    ...(ctx.label === undefined ? {} : { label: ctx.label }),
  };
  const failed = writeHolder(path, holder, now);
  if (failed === undefined) return ok(holder);
  // The directory is ours and has no record yet: remove it, or others wait out orphanAfterMs.
  removeQuietly(ctx, path);
  return unusable(ctx, path, failed.error);
}

function removeQuietly(ctx: Site, path: string): void {
  try {
    rmSync(path, { recursive: true, force: true });
  } catch (e) {
    ctx.logger.warn("file_lock.cleanup_failed", { path, errno: pathErrno(e), err: e });
  }
}

/**
 * Takes the reclaim mutex `<path>.reclaim`: true when taken, false when another process holds it. A
 * mutex older than orphanAfterMs belongs to a process that died inside it and is removed once.
 */
function takeMutex(ctx: Site): Result<boolean, LockFailure> {
  const { mutex } = ctx;
  for (let pass = 0; pass < 2; pass++) {
    try {
      mkdirSync(mutex, { mode: 0o700 });
    } catch (e) {
      if (errorCode(e) !== "EEXIST") return unusable(ctx, mutex, e);
      let age: number;
      try {
        age = ctx.clock.now() - wholeMs(statSync(mutex).mtimeMs);
      } catch {
        continue; // Released between mkdir and stat: try again.
      }
      if (pass > 0 || age < ctx.orphanAfterMs) return ok(false);
      ctx.logger.warn("file_lock.reclaim_mutex_stale", { path: mutex, ageMs: age });
      try {
        rmdirSync(mutex);
      } catch {
        // Another waiter removed it first; the next mkdir decides.
      }
      continue;
    }
    try {
      const at = new Date(ctx.clock.now());
      utimesSync(mutex, at, at);
    } catch {
      // The mutex keeps its file-system time; only its staleness judgement uses it.
    }
    return ok(true);
  }
  return ok(false);
}

/** Tries for the mutex up to `tries` times: true once taken, false while another process keeps it. */
function holdMutex(ctx: Site, tries: number): Result<boolean, LockFailure> {
  for (let i = 0; i < tries; i++) {
    const taken = takeMutex(ctx);
    if (!taken.ok || taken.value) return taken;
  }
  return ok(false);
}

function dropMutex(ctx: Site): void {
  try {
    rmdirSync(ctx.mutex);
  } catch {
    // Already removed as stale by another waiter; nothing of ours is left.
  }
}

type Moved = "moved" | "gone" | "changed";

/**
 * Renames the lock directory aside and removes it. Call it only inside the reclaim mutex, after a re-read
 * that judged the directory with inode `ino`. Inside the mutex nobody else moves or rewrites a held lock,
 * so the directory that moved is that one; a heartbeat or a first record that landed after the re-read
 * does not save it, because it was judged at the re-read. Another directory means something outside this
 * protocol replaced the lock: it is put back, and when that fails it is removed rather than stranded.
 */
function moveAside(ctx: Site, aside: string, ino: number): Result<Moved, LockFailure> {
  try {
    renameSync(ctx.path, aside);
  } catch (e) {
    return errorCode(e) === "ENOENT" ? ok("gone") : unusable(ctx, ctx.path, e);
  }
  let movedIno: number | undefined;
  try {
    movedIno = lstatSync(aside).ino;
  } catch {
    movedIno = undefined; // Gone already: nothing is left to remove.
  }
  if (movedIno === undefined || movedIno === ino) {
    removeQuietly(ctx, aside);
    return ok("moved");
  }
  try {
    renameSync(aside, ctx.path);
  } catch (e) {
    // A directory away from the lock path excludes nobody, and its holder reads `lost`: remove it.
    ctx.logger.error("file_lock.restore_failed", { path: ctx.path, aside, err: e });
    removeQuietly(ctx, aside);
  }
  return ok("changed");
}

/** Moves a stale lock aside under the reclaim mutex, after re-reading it. */
function reclaim(
  ctx: Ctx,
  seen: Seen,
  verdict: Verdict,
  token: string,
): Result<Moved, LockFailure> {
  const taken = takeMutex(ctx);
  if (!taken.ok) return taken;
  if (!taken.value) return contended(seen.holder);
  try {
    const again = observe(ctx, ctx.path);
    if (!again.ok) return again;
    if (again.value === undefined) return ok("gone");
    const current = again.value;
    if (!unchanged(seen, current)) return contended(current.holder);
    ctx.beforeReclaim?.();
    const moved = moveAside(ctx, `${ctx.path}.stale-${token}`, current.dirIno);
    if (moved.ok && moved.value === "changed") return contended(readCurrent(ctx));
    if (moved.ok && moved.value === "moved") {
      ctx.logger.warn("file_lock.reclaimed", {
        path: ctx.path,
        reason: verdict.reason,
        row: verdict.row,
        ...(current.holder === undefined ? {} : { holder: describeHolder(current.holder) }),
      });
    }
    return moved;
  } finally {
    dropMutex(ctx);
  }
}

function readCurrent(ctx: Site): LockHolder | undefined {
  const found = observe(ctx, ctx.path);
  return found.ok ? found.value?.holder : undefined;
}

// ---------------------------------------------------------------------------------------------------
// Release by token: one protocol, shared by LockHandle.release and releaseByToken.

/** What a look at the record found: the token's own (with the open descriptor), another's, none, an error. */
type Look =
  | { readonly kind: "ours"; readonly fd: number }
  | { readonly kind: "foreign" }
  | { readonly kind: "missing" }
  | { readonly kind: "failed"; readonly error: unknown };

function look(s: Site, token: string, flags: "r" | "r+"): Look {
  let fd: number | undefined;
  try {
    fd = openSync(join(s.path, HOLDER_FILE), flags);
    if (parseHolder(readFileSync(fd, "utf8"))?.token === token) return { kind: "ours", fd };
    closeQuietly(fd);
    return { kind: "foreign" };
  } catch (e) {
    if (fd !== undefined) closeQuietly(fd);
    const code = errorCode(e);
    if (code === "ENOENT" || code === "ENOTDIR") return { kind: "missing" };
    s.logger.warn("file_lock.read_failed", { path: s.path, errno: pathErrno(e), err: e });
    return { kind: "failed", error: e };
  }
}

/**
 * Looks at the record and confirms a missing one inside the reclaim mutex: every move of a held lock
 * happens inside it, so a lock that was only moved for a moment is back by then. `unsure` while another
 * process keeps the mutex through `tries` attempts.
 */
function confirmedLook(
  s: Site,
  token: string,
  flags: "r" | "r+",
  tries: number,
): Look | { readonly kind: "unsure" } {
  const seen = look(s, token, flags);
  if (seen.kind !== "missing") return seen;
  const taken = holdMutex(s, tries);
  if (taken.ok && !taken.value) return { kind: "unsure" };
  // A mutex that cannot even be made (its parent gone or closed) is held by nobody mid-move: the
  // second look decides without it.
  try {
    return look(s, token, flags);
  } finally {
    if (taken.ok) dropMutex(s);
  }
}

/**
 * Runs `fn` inside the reclaim mutex while the record at the path still carries `token`, so no reclaimer
 * can swap the directory between the check and what `fn` does to it. `busy` when the mutex stays taken,
 * `foreign` when the record no longer carries the token.
 */
function whileOurs<T>(
  s: Site,
  token: string,
  fn: (seen: Seen) => T,
): { readonly done: T } | "busy" | "failed" | "foreign" {
  const taken = holdMutex(s, MUTEX_TRIES);
  if (!taken.ok) return "failed";
  if (!taken.value) return "busy";
  try {
    const again = observe(s, s.path);
    if (!again.ok) return "failed";
    if (again.value?.holder?.token !== token) return "foreign";
    return { done: fn(again.value) };
  } finally {
    dropMutex(s);
  }
}

/**
 * Gives the lock up in place when it cannot be moved: the record is emptied through the descriptor that
 * proved it ours (never by name, so no other record is touched), and the lock ages out as an orphan after
 * orphanAfterMs, by precedence row 6.
 */
function abandon(s: Site, fd: number, reason: "busy" | "failed"): void {
  try {
    ftruncateSync(fd, 0);
  } catch (e) {
    s.logger.warn("file_lock.cleanup_failed", { path: s.path, errno: pathErrno(e), err: e });
  }
  s.logger.warn("file_lock.release_deferred", { path: s.path, reason });
}

/**
 * Releases the lock whose record `fd` proved to carry `token`: inside the mutex the token is checked again
 * and the directory moved aside and removed. `deferred` when the record was emptied in place instead;
 * `foreign` when the record changed hands before the mutex was taken; `changed` when the directory at the
 * path was replaced outside the protocol and put back.
 */
function releaseHeld(
  s: Site,
  token: string,
  fd: number,
): "released" | "deferred" | "foreign" | "changed" {
  const r = whileOurs(s, token, (seen) => moveAside(s, `${s.path}.released-${token}`, seen.dirIno));
  if (r === "foreign") return "foreign";
  if (r === "busy" || r === "failed") {
    abandon(s, fd, r);
    return "deferred";
  }
  if (!r.done.ok) {
    abandon(s, fd, "failed");
    return "deferred";
  }
  return r.done.value === "changed" ? "changed" : "released";
}

// ---------------------------------------------------------------------------------------------------
// The handle.

function makeHandle(ctx: Ctx, first: LockHolder): LockHandle {
  const { path, logger } = ctx;
  const token = first.token;
  let current = first;
  let released = false;
  let lost = false;
  let stopBeat: Cancel | undefined;

  const markLost = (): void => {
    if (lost) return;
    lost = true;
    stopBeat?.();
    logger.warn("file_lock.lost", { path, holder: describeHolder(current) });
  };

  /**
   * Opens the record and keeps the descriptor while it is still ours; undefined otherwise, and lost once
   * the loss is certain. While another process holds the mutex the answer waits for the next look.
   */
  const openOurs = (flags: "r" | "r+"): number | undefined => {
    const seen = confirmedLook(ctx, token, flags, 1);
    if (seen.kind === "ours") return seen.fd;
    if (seen.kind === "foreign" || seen.kind === "missing") markLost();
    return undefined;
  };

  const heartbeat = (): boolean => {
    if (released || lost) return false;
    const fd = openOurs("r");
    if (fd === undefined) return false;
    try {
      // The descriptor pins the record that carried our token: a reclaimer's new record is another file.
      const at = new Date(ctx.clock.now());
      futimesSync(fd, at, at);
      return true;
    } catch (e) {
      logger.warn("file_lock.heartbeat_failed", { path, errno: pathErrno(e), err: e });
      return false;
    } finally {
      closeQuietly(fd);
    }
  };

  const releaseOurs = (): void => {
    // Read first: a record that is not ours is left untouched, never moved, not even for a moment.
    const fd = openOurs("r+");
    if (fd === undefined) return;
    try {
      const r = releaseHeld(ctx, token, fd);
      if (r === "foreign" || r === "changed") markLost();
    } finally {
      closeQuietly(fd);
    }
  };

  const handle: LockHandle = {
    token,
    get holder(): LockHolder {
      return current;
    },
    get lost(): boolean {
      if (!lost && !released) {
        const fd = openOurs("r");
        if (fd !== undefined) closeQuietly(fd);
      }
      return lost;
    },
    heartbeat,
    setChild(pid: number): void {
      invariant(
        Number.isSafeInteger(pid) && pid > 0,
        "a child pid must be a positive whole number",
      );
      if (released || lost) return;
      const fd = openOurs("r");
      if (fd === undefined) return;
      closeQuietly(fd);
      const next: LockHolder = { ...current, childPid: pid };
      // Inside the mutex the directory at the path is the one whose token was just checked.
      const r = whileOurs(ctx, token, () => writeHolder(path, next, ctx.clock.now()));
      if (r === "foreign") {
        markLost();
        return;
      }
      if (r === "busy" || r === "failed") {
        logger.warn("file_lock.set_child_failed", { path, reason: r });
      } else if (r.done === undefined) {
        current = next;
      } else {
        logger.warn("file_lock.set_child_failed", {
          path,
          errno: pathErrno(r.done.error),
          err: r.done.error,
        });
      }
    },
    release(): void {
      if (released) return;
      released = true;
      stopBeat?.();
      if (lost) return;
      try {
        releaseOurs();
      } catch (e) {
        // Unreachable by design (every step catches); kept so an exit handler can never throw.
        logger.error("file_lock.release_failed", { path, err: e });
      }
    },
  };

  const l = ctx.liveness;
  if (l.mode === "progress" && l.autoHeartbeatMs !== undefined) {
    stopBeat = every(ctx.beatClock, l.autoHeartbeatMs, () => {
      heartbeat();
    });
  }
  return handle;
}

// ---------------------------------------------------------------------------------------------------
// The entry points.

/** Takes the lock now or reports why not: `contended` (with the holder when readable) or `unusable`. */
export function tryAcquire(o: LockOptions): Result<LockHandle, LockFailure> {
  const ctx = resolve(o);
  const token = randomToken(ctx.random, TOKEN_BYTES);
  let last: LockHolder | undefined;
  for (let pass = 0; pass < PASSES; pass++) {
    const made = create(ctx, token);
    if (!made.ok) return made;
    if (made.value !== undefined) return ok(makeHandle(ctx, made.value));
    const found = observe(ctx, ctx.path);
    if (!found.ok) return found;
    const seen = found.value;
    if (seen === undefined) continue; // Released between mkdir and the read.
    last = seen.holder;
    const verdict = judge(seen, {
      self: ctx.self,
      liveness: ctx.liveness,
      orphanAfterMs: ctx.orphanAfterMs,
      now: ctx.clock.now(),
    });
    if (!verdict.reclaim) return contended(seen.holder);
    const reclaimed = reclaim(ctx, seen, verdict, token);
    if (!reclaimed.ok) return reclaimed;
  }
  return contended(last);
}

/** Options for releaseByToken; each means what it means in LockOptions. */
export interface ReleaseOptions {
  /** How long the reclaim mutex may stand before it counts as left by a dead process. Default 10_000. */
  readonly orphanAfterMs?: number;
  readonly clock?: Clock;
  readonly logger?: Logger;
}

/**
 * How a release by token ended: `released` (the lock is removed), `deferred` (another process kept the
 * reclaim mutex, so the record was emptied in place and the lock ages out after orphanAfterMs), or
 * `gone` (nothing is at the path).
 */
export type Released = "released" | "deferred" | "gone";

/** What is at the path when it is not the token's: nothing (`gone`), or a lock someone else holds. */
function notOurs(s: Site): Result<"gone", LockFailure> {
  const found = observe(s, s.path);
  if (!found.ok) return found;
  return found.value === undefined ? ok("gone") : contended(found.value.holder);
}

function releaseAt(s: Site, token: string): Result<Released, LockFailure> {
  // Read first: a record that does not carry the token is left untouched, never moved.
  const seen = confirmedLook(s, token, "r+", MUTEX_TRIES);
  if (seen.kind === "failed") return unusable(s, s.path, seen.error);
  if (seen.kind === "unsure") return contended(undefined);
  if (seen.kind !== "ours") return notOurs(s);
  try {
    const r = releaseHeld(s, token, seen.fd);
    return r === "released" || r === "deferred" ? ok(r) : notOurs(s);
  } finally {
    closeQuietly(seen.fd);
  }
}

/**
 * Releases the lock at `path` when its record carries `token`, without the handle: for a process that
 * recorded a claim another process took. It runs the handle's own release, inside the same reclaim mutex,
 * so a lock another holder has taken since is never moved or removed. A record with another token, or
 * none, gives `contended` (with the holder when readable); an I/O failure gives `unusable`. Synchronous,
 * never throws for a file-system condition; safe in an exit handler.
 */
export function releaseByToken(
  path: string,
  token: string,
  o: ReleaseOptions = {},
): Result<Released, LockFailure> {
  const s = site({ path, ...o });
  invariant(token !== "", "a lock token must not be empty");
  try {
    return releaseAt(s, token);
  } catch (e) {
    // Unreachable by design (every step catches); kept so an exit handler can never throw.
    s.logger.error("file_lock.release_failed", { path, err: e });
    return unusable(s, path, e);
  }
}

function aborted(): Result<never, LockFailure> {
  return err(LockFailures.make("aborted", "stopped waiting for the lock"));
}

/** Waits for the lock, trying every pollMs, until it is taken, unusable, or the signal aborts. */
export async function acquire(o: AcquireOptions): Promise<Result<LockHandle, LockFailure>> {
  const pollMs = o.pollMs ?? DEFAULT_POLL_MS;
  invariant(positive(pollMs), "pollMs must be a positive, finite number");
  const clock = o.clock ?? systemClock();
  const wait = o.signal === undefined ? { clock } : { clock, signal: o.signal };
  if (o.signal?.aborted === true) return aborted();
  let ticket: Ticket | undefined;
  let waitingOn: string | undefined;
  const refused = (key: string, holder: LockHolderInfo | undefined): void => {
    if (key === waitingOn) return;
    waitingOn = key;
    o.onWait?.(holder);
  };
  try {
    if (o.order === "arrival") {
      const ctx = resolve(o);
      const staleAfterMs = Math.max(ctx.orphanAfterMs, MISSED_POLLS * pollMs);
      try {
        ticket = takeTicket({ path: o.path, staleAfterMs, clock, random: ctx.random });
      } catch (e) {
        return unusable(ctx, `${o.path}.queue`, e);
      }
    }
    for (;;) {
      let first = true;
      try {
        first = ticket?.first() ?? true;
      } catch (e) {
        return unusable(site(o), `${o.path}.queue`, e);
      }
      if (first) {
        const r = tryAcquire(o);
        if (r.ok || r.error.kind !== "contended") return r;
        refused(contendedTokens.get(r.error) ?? "", r.error.holder);
      } else {
        // Between two holders there is no record to name: keep the last one reported.
        const holder = readHolder(o.path);
        if (holder !== undefined || waitingOn === undefined)
          refused(holder?.token ?? "", holder === undefined ? undefined : holderInfo(holder));
      }
      const slept = await sleep(pollMs, wait);
      if (!slept.ok) return aborted();
    }
  } finally {
    ticket?.leave();
  }
}
