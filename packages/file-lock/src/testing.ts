// The conformance kits: fileLockContract runs the lock on a real directory with the fake probe and the
// fake clock, one case per precedence row plus the races, denials and file modes; probeContract holds
// the system probe and the fake to one meaning of "alive".
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmdirSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { FakeClock } from "@keel-kit/base/testing/clock";
import {
  type CaseContext,
  type Contract,
  defineContract,
  type RunOptions,
  runContract,
  type TestApi,
} from "@keel-kit/contract-kit";
import type { Result } from "@keel-kit/result";
import { type LockFailure, LockFailures } from "./failures.ts";
import {
  describeHolder,
  HOLDER_FILE,
  holderInfo,
  type LockHolder,
  type LockHolderInfo,
  readHolder,
} from "./holder.ts";
import type { Liveness } from "./judge.ts";
import {
  acquire,
  type LockHandle,
  type LockOptions,
  type Released,
  type ReleaseOptions,
  releaseByToken,
  tryAcquire,
} from "./lock.ts";
import type { Probe } from "./probe.ts";
import type { FakeProbe } from "./testing/probe.ts";

/** The errno cases a subject can stage; each needs a file system in that state. */
export const STAGED_ERRNOS = ["EACCES", "EROFS", "ENOSPC"] as const;
export type StagedErrno = (typeof STAGED_ERRNOS)[number];

/** One file system under test, with the fake probe and fake clock driving every judgement. */
export interface FileLockSubject {
  /** An empty directory on that file system, fresh per case; each case's locks go below it. */
  readonly dir: string;
  /** Base options for a lock at path. They must spread in `probe` (host, pid, instanceId, isAlive) and `clock`. */
  options(path: string): LockOptions;
  readonly probe: FakeProbe;
  /**
   * The lock's time; the contract moves it. Start it at or before the real time: a file time the file
   * system sets itself then reads as young, never as stale.
   */
  readonly clock: FakeClock;
  /**
   * Lock paths where acquiring meets that errno: a directory without write permission, a read-only
   * mount, a full volume. A case whose path is missing fails; skip it with a reason instead.
   */
  readonly unusable?: { readonly [K in StagedErrno]?: string };
}

const PID: Liveness = { mode: "pid" };
const progress = (staleAfterMs: number, autoHeartbeatMs?: number): Liveness =>
  autoHeartbeatMs === undefined
    ? { mode: "progress", staleAfterMs }
    : { mode: "progress", staleAfterMs, autoHeartbeatMs };

/** Options for a lock at `<dir>/lock` as this process, with the given liveness. */
function own(s: FileLockSubject, liveness: Liveness, extra?: Partial<LockOptions>): LockOptions {
  return { ...s.options(join(s.dir, "lock")), liveness, ...extra };
}

/** Options as another live process on this host (or the host given), with its own pid and instance. */
function as(
  s: FileLockSubject,
  pid: number,
  liveness: Liveness,
  extra?: Partial<LockOptions>,
): LockOptions {
  s.probe.alive.add(pid);
  return own(s, liveness, { pid, instanceId: `instance-${String(pid)}`, ...extra });
}

/** Takes the lock or fails the case; released at the end of the case. */
function take(ctx: CaseContext, o: LockOptions): LockHandle {
  const r = tryAcquire(o);
  if (!r.ok) throw new Error(`expected the lock, got ${r.error.kind}: ${r.error.message}`);
  ctx.onCleanup(() => r.value.release());
  return r.value;
}

/**
 * A holder as a contended failure or onWait names it: every field of the record but the token, in a fixed
 * order. A holder that carries a token anyway reads `token-exposed`, so every case that meets a refusal
 * also checks that the token stayed in the record.
 */
function named(h: LockHolderInfo): string {
  if ("token" in h) return "token-exposed";
  return JSON.stringify([h.pid, h.host, h.instanceId, h.startedAt, h.label, h.childPid]);
}

/** How a refusal names the holder of this handle. */
function heldBy(held: LockHandle): string {
  return named(holderInfo(held.holder));
}

/**
 * A comparable summary of an outcome: "ok" for a handle, the outcome of a release by token, or the
 * failure kind with the holder or errno.
 */
function outcome(r: Result<LockHandle | Released, LockFailure>): string {
  if (r.ok) return typeof r.value === "string" ? r.value : "ok";
  const e = r.error;
  if (e.kind === "contended") return `contended:${e.holder === undefined ? "-" : named(e.holder)}`;
  if (e.kind === "unusable") return `unusable:${e.errno}`;
  return e.kind;
}

function attempt(ctx: CaseContext, o: LockOptions): string {
  const r = tryAcquire(o);
  if (r.ok) ctx.onCleanup(() => r.value.release());
  return outcome(r);
}

/** Releases `<dir>/lock` by token, as a process that holds no handle for it; the outcome summarized. */
function releaseVia(s: FileLockSubject, token: string, extra?: ReleaseOptions): string {
  return outcome(releaseByToken(join(s.dir, "lock"), token, { clock: s.clock, ...extra }));
}

/** A lock directory with no readable record, as a crashed acquirer leaves it, aged from now. */
function orphan(s: FileLockSubject, record?: string): string {
  const path = join(s.dir, "lock");
  mkdirSync(path, { mode: 0o700 });
  if (record !== undefined) writeFileSync(join(path, HOLDER_FILE), record, { mode: 0o600 });
  const at = new Date(s.clock.now());
  utimesSync(path, at, at);
  return path;
}

/**
 * Sets the case directory's mtime to a time long past and returns a check that it is still that time.
 * Any rename, mkdir or removal beside the lock moves it, so the check proves nothing there was touched.
 */
function untouched(s: FileLockSubject): () => boolean {
  const past = new Date(s.clock.now() - 86_400_000);
  utimesSync(s.dir, past, past);
  return () => Math.round(statSync(s.dir).mtimeMs) === past.getTime();
}

/** A reclaim mutex as another process holds it mid-move: young, so nobody clears it as stale. */
function busyMutex(s: FileLockSubject, ctx: CaseContext): string {
  const mutex = join(s.dir, "lock.reclaim");
  mkdirSync(mutex);
  const at = new Date(s.clock.now());
  utimesSync(mutex, at, at);
  ctx.onCleanup(() => {
    if (existsSync(mutex)) rmdirSync(mutex);
  });
  return mutex;
}

function holderMtime(path: string): number {
  return Math.round(statSync(join(path, HOLDER_FILE)).mtimeMs);
}

function stagedPath(s: FileLockSubject, errno: StagedErrno): string {
  const path = s.unusable?.[errno];
  if (path === undefined) {
    throw new Error(
      `the subject stages no ${errno} path; give one, or skip this case with a reason`,
    );
  }
  return path;
}

const unusableCase = (errno: StagedErrno) => ({
  name: `${errno} gives unusable with a typed errno`,
  run(s: FileLockSubject, ctx: CaseContext): void {
    const path = stagedPath(s, errno);
    ctx.equal(attempt(ctx, { ...s.options(path), liveness: PID }), `unusable:${errno}`);
  },
});

export const fileLockContract: Contract<FileLockSubject> = defineContract<FileLockSubject>(
  "file-lock",
  [
    {
      name: "row 1: our host and pid with another instanceId is a previous life, reclaimed",
      run(s, ctx) {
        const before = take(ctx, own(s, PID, { instanceId: "before-restart" }));
        ctx.equal(attempt(ctx, own(s, PID, { instanceId: "after-restart" })), "ok");
        ctx.equal(before.lost, true, "the previous life's handle");
      },
    },
    {
      name: "row 2: our host, pid and instanceId under another token is contended",
      run(s, ctx) {
        const first = take(ctx, own(s, PID));
        ctx.equal(attempt(ctx, own(s, PID)), `contended:${heldBy(first)}`);
        ctx.equal(attempt(ctx, own(s, progress(1_000))), `contended:${heldBy(first)}`, "progress");
      },
    },
    {
      name: "row 3: same host with the pid and the child dead is reclaimed",
      run(s, ctx) {
        const dead = take(ctx, as(s, 2000, PID));
        dead.setChild(2001);
        s.probe.alive.add(2001);
        s.probe.alive.delete(2000);
        s.probe.alive.delete(2001);
        ctx.equal(attempt(ctx, own(s, PID)), "ok");
      },
    },
    {
      name: "row 3: dead pids are reclaimed in progress mode while the heartbeat is fresh",
      run(s, ctx) {
        take(ctx, as(s, 2000, progress(60_000)));
        s.probe.alive.delete(2000);
        ctx.equal(attempt(ctx, own(s, progress(60_000))), "ok");
      },
    },
    {
      name: "row 4: pid mode, a live pid holds however old the lock is",
      run: async (s, ctx) => {
        const held = take(ctx, as(s, 2000, PID));
        await s.clock.advance(86_400_000);
        ctx.equal(attempt(ctx, own(s, PID)), `contended:${heldBy(held)}`);
      },
    },
    {
      name: "row 4: pid mode, a live child holds after the pid died",
      run(s, ctx) {
        const held = take(ctx, as(s, 2000, PID));
        held.setChild(2001);
        s.probe.alive.add(2001);
        s.probe.alive.delete(2000);
        ctx.equal(attempt(ctx, own(s, PID)), `contended:${heldBy(held)}`);
      },
    },
    {
      name: "row 4: pid mode, a foreign host always holds",
      run: async (s, ctx) => {
        const held = take(ctx, as(s, 2000, PID, { host: "elsewhere" }));
        s.probe.alive.delete(2000);
        await s.clock.advance(86_400_000);
        ctx.equal(attempt(ctx, own(s, PID)), `contended:${heldBy(held)}`);
      },
    },
    {
      name: "row 5: progress mode, older than staleAfterMs is reclaimed though the pid is alive",
      run: async (s, ctx) => {
        const held = take(ctx, as(s, 2000, progress(1_000)));
        await s.clock.advance(1_000);
        ctx.equal(
          attempt(ctx, own(s, progress(1_000))),
          `contended:${heldBy(held)}`,
          "at the bound",
        );
        await s.clock.advance(1);
        ctx.equal(attempt(ctx, own(s, progress(1_000))), "ok", "past the bound");
        ctx.equal(held.lost, true, "the stale handle");
      },
    },
    {
      name: "row 5: progress mode, a heartbeat keeps the lock held",
      run: async (s, ctx) => {
        const path = join(s.dir, "lock");
        const held = take(ctx, as(s, 2000, progress(1_000)));
        await s.clock.advance(800);
        ctx.equal(held.heartbeat(), true, "heartbeat");
        ctx.equal(holderMtime(path), s.clock.now(), "the record's mtime");
        await s.clock.advance(800);
        ctx.equal(attempt(ctx, own(s, progress(1_000))), `contended:${heldBy(held)}`);
      },
    },
    {
      name: "row 5: progress mode, a foreign host is judged on progress only",
      run: async (s, ctx) => {
        const held = take(ctx, as(s, 2000, progress(1_000), { host: "elsewhere" }));
        await s.clock.advance(500);
        ctx.equal(attempt(ctx, own(s, progress(1_000))), `contended:${heldBy(held)}`, "fresh");
        await s.clock.advance(501);
        ctx.equal(attempt(ctx, own(s, progress(1_000))), "ok", "stale");
      },
    },
    {
      name: "row 6: a missing record is held while the directory is young, then reclaimed",
      run: async (s, ctx) => {
        orphan(s);
        ctx.equal(attempt(ctx, own(s, PID, { orphanAfterMs: 5_000 })), "contended:-", "young");
        await s.clock.advance(5_000);
        ctx.equal(attempt(ctx, own(s, PID, { orphanAfterMs: 5_000 })), "ok", "orphaned");
      },
    },
    {
      name: "row 6: an unreadable record is held while the directory is young, then reclaimed",
      run: async (s, ctx) => {
        orphan(s, '{"pid":');
        const o = own(s, progress(1_000), { orphanAfterMs: 5_000 });
        await s.clock.advance(4_999);
        ctx.equal(attempt(ctx, o), "contended:-", "young");
        await s.clock.advance(1);
        ctx.equal(attempt(ctx, o), "ok", "orphaned");
      },
    },
    {
      name: "two acquirers give one winner",
      run(s, ctx) {
        const a = tryAcquire(as(s, 2000, PID));
        const b = tryAcquire(as(s, 3000, PID));
        if (a.ok) ctx.onCleanup(() => a.value.release());
        if (b.ok) ctx.onCleanup(() => b.value.release());
        ctx.equal([outcome(a), outcome(b)], ["ok", `contended:${a.ok ? heldBy(a.value) : "-"}`]);
      },
    },
    {
      name: "two waiters reclaiming one stale lock give one winner",
      run(s, ctx) {
        take(ctx, as(s, 2000, PID));
        s.probe.alive.delete(2000);
        let inner = "not run";
        const outer = tryAcquire(
          as(s, 3000, PID, {
            beforeReclaim: () => {
              inner = attempt(ctx, as(s, 4000, PID));
            },
          }),
        );
        if (outer.ok) ctx.onCleanup(() => outer.value.release());
        ctx.equal(outcome(outer), "ok", "the waiter holding the reclaim mutex");
        ctx.equal(inner.startsWith("contended"), true, `the other waiter: ${inner}`);
        ctx.equal(readHolder(join(s.dir, "lock"))?.pid, 3000, "the record");
      },
    },
    {
      name: "a reclaim mutex left by a dead reclaimer is cleared after orphanAfterMs",
      run: async (s, ctx) => {
        take(ctx, as(s, 2000, PID));
        s.probe.alive.delete(2000);
        const mutex = join(s.dir, "lock.reclaim");
        mkdirSync(mutex);
        const at = new Date(s.clock.now());
        utimesSync(mutex, at, at);
        const o = own(s, PID, { orphanAfterMs: 5_000 });
        ctx.equal(attempt(ctx, o).startsWith("contended"), true, "while the mutex is young");
        await s.clock.advance(5_000);
        ctx.equal(attempt(ctx, o), "ok", "once it is orphaned");
        ctx.equal(readdirSync(s.dir), ["lock"], "nothing left beside the lock");
      },
    },
    {
      name: "a SIGKILLed wrapper with a live child keeps the lock until the child dies",
      run(s, ctx) {
        const wrapper = take(ctx, as(s, 2000, PID));
        s.probe.alive.add(2001);
        wrapper.setChild(2001);
        ctx.equal(readHolder(join(s.dir, "lock"))?.childPid, 2001, "the record names the child");
        s.probe.alive.delete(2000);
        ctx.equal(attempt(ctx, own(s, PID)), `contended:${heldBy(wrapper)}`, "child alive");
        s.probe.alive.delete(2001);
        ctx.equal(attempt(ctx, own(s, PID)), "ok", "child dead");
      },
    },
    {
      name: "a foreign-token release is a no-op, and a reclaimed handle reports lost",
      run(s, ctx) {
        const path = join(s.dir, "lock");
        const old = take(ctx, as(s, 2000, PID));
        s.probe.alive.delete(2000);
        const now = take(ctx, own(s, PID));
        const same = untouched(s);
        // The old handle has not looked yet: release must check the token itself, before it moves
        // anything. Moving the new holder's lock even for a moment lets a third process take it.
        old.release();
        ctx.equal(same(), true, "nothing beside the lock was renamed, made or removed");
        ctx.equal(readHolder(path), now.holder, "the new holder's record after the old release");
        ctx.equal([old.lost, now.lost], [true, false], "lost");
        ctx.equal(now.heartbeat(), true, "the new handle's heartbeat");
      },
    },
    {
      name: "a reclaimed handle neither heartbeats nor records a child",
      run(s, ctx) {
        const path = join(s.dir, "lock");
        const old = take(ctx, as(s, 2000, PID));
        s.probe.alive.delete(2000);
        const now = take(ctx, own(s, PID));
        const same = untouched(s);
        // setChild meets the loss unannounced, so it must check the token itself.
        old.setChild(2001);
        ctx.equal(readHolder(path), now.holder, "the new holder's record");
        ctx.equal(same(), true, "nothing beside the lock was touched");
        ctx.equal(old.heartbeat(), false, "the old handle's heartbeat");
        ctx.equal(old.lost, true, "lost");
      },
    },
    {
      name: "a release that meets a busy reclaim mutex leaves an orphan that ages out",
      run: async (s, ctx) => {
        const path = join(s.dir, "lock");
        const held = take(ctx, own(s, PID, { orphanAfterMs: 5_000 }));
        busyMutex(s, ctx);
        // Another process is mid-move: the release must not rename the lock under it.
        held.release();
        ctx.equal(existsSync(path), true, "the lock stays in place");
        ctx.equal(readHolder(path), undefined, "its record is emptied");
        const at = new Date(s.clock.now());
        utimesSync(path, at, at);
        const next = own(s, PID, { orphanAfterMs: 5_000, instanceId: "next" });
        ctx.equal(attempt(ctx, next), "contended:-", "while young");
        await s.clock.advance(5_000);
        ctx.equal(attempt(ctx, next), "ok", "once orphaned");
        ctx.equal(readdirSync(s.dir), ["lock"], "nothing left beside the lock");
      },
    },
    {
      name: "a lock moved aside for a moment is not lost, and its heartbeat goes on",
      run: async (s, ctx) => {
        const path = join(s.dir, "lock");
        const held = take(ctx, own(s, progress(1_000, 300), { heartbeatClock: s.clock }));
        const mutex = busyMutex(s, ctx);
        renameSync(path, `${path}.moving`);
        ctx.equal([held.heartbeat(), held.lost], [false, false], "while moved");
        renameSync(`${path}.moving`, path);
        rmdirSync(mutex);
        ctx.equal([held.heartbeat(), held.lost], [true, false], "once back");
        await s.clock.advance(5_000);
        ctx.equal(
          attempt(ctx, as(s, 2000, progress(1_000))),
          `contended:${heldBy(held)}`,
          "the auto heartbeat kept beating",
        );
      },
    },
    {
      name: "setChild records nothing while another process holds the reclaim mutex",
      run(s, ctx) {
        const path = join(s.dir, "lock");
        const held = take(ctx, own(s, PID));
        const mutex = busyMutex(s, ctx);
        held.setChild(2001);
        ctx.equal(readHolder(path)?.childPid, undefined, "while the mutex is held");
        rmdirSync(mutex);
        held.setChild(2001);
        ctx.equal(readHolder(path)?.childPid, 2001, "once it is free");
        ctx.equal(held.holder.childPid, 2001, "the handle");
      },
    },
    {
      name: "a record this process cannot read gives unusable EACCES, never a reclaim",
      run: async (s, ctx) => {
        const path = join(s.dir, "lock");
        const held = take(ctx, as(s, 2000, PID));
        const file = join(path, HOLDER_FILE);
        chmodSync(file, 0o000);
        ctx.onCleanup(() => chmodSync(file, 0o600));
        await s.clock.advance(86_400_000);
        ctx.equal(attempt(ctx, own(s, PID)), "unusable:EACCES");
        chmodSync(file, 0o600);
        ctx.equal(readHolder(path)?.token, held.token, "the live holder keeps its lock");
      },
    },
    {
      name: "release removes the lock, only once, and leaves nothing behind",
      run(s, ctx) {
        const held = take(ctx, own(s, PID));
        held.release();
        ctx.equal(readdirSync(s.dir), [], "after release");
        ctx.equal([held.lost, held.heartbeat()], [false, false], "a released handle");
        const next = take(ctx, as(s, 2000, PID));
        held.release();
        ctx.equal(readHolder(join(s.dir, "lock"))?.token, next.token, "a second release");
      },
    },
    {
      name: "releaseByToken removes the lock whose record carries the token, and leaves nothing behind",
      run(s, ctx) {
        const held = take(ctx, as(s, 2000, PID));
        ctx.equal(releaseVia(s, held.token), "released", "the first release");
        ctx.equal(readdirSync(s.dir), [], "after release");
        ctx.equal([held.lost, held.heartbeat()], [true, false], "the holder's handle");
        ctx.equal(releaseVia(s, held.token), "gone", "a second release");
        held.release();
        ctx.equal(readdirSync(s.dir), [], "after the handle's own release");
      },
    },
    {
      name: "releaseByToken with another token is contended and touches nothing",
      run(s, ctx) {
        const path = join(s.dir, "lock");
        const held = take(ctx, as(s, 2000, PID));
        const same = untouched(s);
        ctx.equal(releaseVia(s, "canary-not-the-token"), `contended:${heldBy(held)}`);
        ctx.equal(same(), true, "nothing beside the lock was renamed, made or removed");
        ctx.equal(readHolder(path), held.holder, "the holder's record");
        ctx.equal([held.lost, held.heartbeat()], [false, true], "the holder's handle");
      },
    },
    {
      name: "releaseByToken after a reclaim never removes the new holder's lock",
      run(s, ctx) {
        const path = join(s.dir, "lock");
        const old = take(ctx, as(s, 2000, PID));
        s.probe.alive.delete(2000);
        const now = take(ctx, own(s, PID));
        const same = untouched(s);
        ctx.equal(releaseVia(s, old.token), `contended:${heldBy(now)}`);
        ctx.equal(same(), true, "nothing beside the lock was renamed, made or removed");
        ctx.equal(readHolder(path), now.holder, "the new holder's record");
        ctx.equal([now.lost, now.heartbeat()], [false, true], "the new handle");
      },
    },
    {
      name: "releaseByToken during a reclaim of the same lock defers, and the reclaim wins",
      run(s, ctx) {
        const old = take(ctx, as(s, 2000, PID));
        s.probe.alive.delete(2000);
        let inner = "not run";
        const outer = tryAcquire(
          as(s, 3000, PID, {
            beforeReclaim: () => {
              inner = releaseVia(s, old.token);
            },
          }),
        );
        if (outer.ok) ctx.onCleanup(() => outer.value.release());
        ctx.equal(outcome(outer), "ok", "the reclaimer holding the mutex");
        ctx.equal(inner, "deferred", "the release by token");
        ctx.equal(readHolder(join(s.dir, "lock"))?.pid, 3000, "the record");
        ctx.equal(readdirSync(s.dir), ["lock"], "nothing left beside the lock");
      },
    },
    {
      name: "releaseByToken that meets a busy reclaim mutex empties the record, and the lock ages out",
      run: async (s, ctx) => {
        const path = join(s.dir, "lock");
        const held = take(ctx, as(s, 2000, PID, { orphanAfterMs: 5_000 }));
        busyMutex(s, ctx);
        ctx.equal(releaseVia(s, held.token, { orphanAfterMs: 5_000 }), "deferred");
        ctx.equal(existsSync(path), true, "the lock stays in place");
        ctx.equal(readHolder(path), undefined, "its record is emptied");
        const at = new Date(s.clock.now());
        utimesSync(path, at, at);
        const next = own(s, PID, { orphanAfterMs: 5_000 });
        ctx.equal(attempt(ctx, next), "contended:-", "while young");
        await s.clock.advance(5_000);
        ctx.equal(attempt(ctx, next), "ok", "once orphaned");
        ctx.equal(readdirSync(s.dir), ["lock"], "nothing left beside the lock");
      },
    },
    {
      name: "releaseByToken leaves a lock directory without a record to its acquirer",
      run(s, ctx) {
        const path = orphan(s);
        ctx.equal(releaseVia(s, "canary-not-the-token"), "contended:-");
        ctx.equal(existsSync(path), true, "the directory stays");
      },
    },
    {
      name: "releaseByToken on a record this process cannot read gives unusable EACCES, and the lock stays",
      run(s, ctx) {
        const path = join(s.dir, "lock");
        const held = take(ctx, as(s, 2000, PID));
        const file = join(path, HOLDER_FILE);
        chmodSync(file, 0o000);
        ctx.onCleanup(() => chmodSync(file, 0o600));
        ctx.equal(releaseVia(s, held.token), "unusable:EACCES");
        chmodSync(file, 0o600);
        ctx.equal(readHolder(path)?.token, held.token, "the holder keeps its lock");
      },
    },
    {
      name: "the record names the holder and the label, and the files are private",
      run(s, ctx) {
        const path = join(s.dir, "lock");
        const held = take(ctx, own(s, PID, { label: "build of target-a" }));
        const expected: LockHolder = {
          pid: s.probe.pid,
          host: s.probe.host,
          instanceId: s.probe.instanceId,
          startedAt: s.clock.now(),
          token: held.token,
          label: "build of target-a",
        };
        ctx.equal(readHolder(path), expected, "the record");
        ctx.equal(held.holder, expected, "the handle");
        ctx.equal(statSync(join(path, HOLDER_FILE)).mode & 0o777, 0o600, "holder file mode");
        ctx.equal(statSync(path).mode & 0o777, 0o700, "lock directory mode");
        ctx.equal(describeHolder(expected).endsWith(", build of target-a"), true, "described");
      },
    },
    {
      name: "a label is recorded on one line, without a URL or a credential",
      run(s, ctx) {
        const path = join(s.dir, "lock");
        const secret = `ghp_${"a".repeat(36)}`;
        const label = `deploy to https://host.example/x?key=pw\n  with ${secret}`;
        const held = take(ctx, own(s, PID, { label }));
        ctx.equal(readHolder(path)?.label, "deploy to [url]; with [redacted]", "the record");
        ctx.equal(held.holder.label, "deploy to [url]; with [redacted]", "the handle");
      },
    },
    {
      name: "a refusal names the holder without its token, in the failure, its message and its wire form",
      run: async (s, ctx) => {
        const held = take(ctx, as(s, 2000, PID, { label: "build of target-a" }));
        const refusals = [
          tryAcquire(own(s, PID)),
          releaseByToken(join(s.dir, "lock"), "canary-not-the-token", { clock: s.clock }),
        ];
        for (const r of refusals) {
          if (r.ok || r.error.kind !== "contended") {
            ctx.equal(outcome(r), "contended", "refused");
            continue;
          }
          ctx.equal(r.error.holder, holderInfo(held.holder), "the holder");
          ctx.equal(r.error.message.includes(held.token), false, "the message");
          const wire = JSON.stringify(LockFailures.toWire(r.error));
          ctx.equal(wire.includes(held.token), false, "the wire form");
        }
        const controller = new AbortController();
        const waits: unknown[] = [];
        const pending = acquire({
          ...own(s, PID),
          pollMs: 100,
          signal: controller.signal,
          onWait: (h) => waits.push(h),
        });
        await s.clock.advance(0);
        controller.abort();
        ctx.equal(outcome(await pending), "aborted", "the waiter");
        ctx.equal(waits, [holderInfo(held.holder)], "onWait");
      },
    },
    {
      name: "the auto heartbeat keeps a progress lock fresh and stops on release",
      run: async (s, ctx) => {
        const held = take(ctx, as(s, 2000, progress(1_000, 300), { heartbeatClock: s.clock }));
        await s.clock.advance(5_000);
        ctx.equal(attempt(ctx, own(s, progress(1_000))), `contended:${heldBy(held)}`);
        held.release();
        ctx.equal(s.clock.pending(), 0, "timers left");
      },
    },
    {
      name: "acquire waits, reports the holder once, and takes the lock when it is released",
      run: async (s, ctx) => {
        const held = take(ctx, as(s, 2000, PID));
        const waits: (string | undefined)[] = [];
        const pending = acquire({
          ...own(s, PID),
          pollMs: 100,
          onWait: (h) => waits.push(h === undefined ? undefined : named(h)),
        });
        await s.clock.advance(350);
        held.release();
        await s.clock.advance(100);
        const r = await pending;
        if (r.ok) ctx.onCleanup(() => r.value.release());
        ctx.equal(outcome(r), "ok", "after release");
        ctx.equal(waits, [heldBy(held)], "onWait");
      },
    },
    {
      name: "an abort while waiting gives aborted",
      run: async (s, ctx) => {
        take(ctx, as(s, 2000, PID));
        const controller = new AbortController();
        const pending = acquire({ ...own(s, PID), pollMs: 100, signal: controller.signal });
        await s.clock.advance(250);
        controller.abort();
        ctx.equal(outcome(await pending), "aborted", "aborted while waiting");
        ctx.equal(
          outcome(await acquire({ ...own(s, PID), signal: controller.signal })),
          "aborted",
          "already aborted",
        );
      },
    },
    {
      name: "a path that is not a directory gives unusable ENOTDIR",
      run(s, ctx) {
        const path = join(s.dir, "lock");
        writeFileSync(path, "not a lock");
        ctx.equal(attempt(ctx, own(s, PID)), "unusable:ENOTDIR", "a file at the path");
        ctx.equal(
          attempt(ctx, { ...s.options(join(path, "inner")), liveness: PID }),
          "unusable:ENOTDIR",
          "a file as the parent",
        );
      },
    },
    ...STAGED_ERRNOS.map(unusableCase),
  ],
);

export const describeFileLockConformance = (
  make: () => FileLockSubject | Promise<FileLockSubject>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(fileLockContract, make, api, o);

/** A probe under test, with two pids the environment provides. */
export interface ProbeSubject {
  readonly probe: Probe;
  /** A pid with no process behind it. */
  readonly deadPid: number;
  /** A live process the probe's process may not signal (EPERM), such as pid 1 for a normal user. */
  readonly otherLivePid: number;
}

export const probeContract: Contract<ProbeSubject> = defineContract<ProbeSubject>("probe", [
  {
    name: "names a host, a positive whole pid and an instanceId",
    run({ probe }, ctx) {
      ctx.equal(
        [
          probe.host !== "",
          Number.isSafeInteger(probe.pid) && probe.pid > 0,
          probe.instanceId !== "",
        ],
        [true, true, true],
      );
    },
  },
  {
    name: "its own pid is alive",
    run({ probe }, ctx) {
      ctx.equal(probe.isAlive(probe.pid), true);
    },
  },
  {
    name: "a pid without a process is dead",
    run({ probe, deadPid }, ctx) {
      ctx.equal(probe.isAlive(deadPid), false);
    },
  },
  {
    name: "a live process it may not signal counts as alive",
    run({ probe, otherLivePid }, ctx) {
      ctx.equal(probe.isAlive(otherLivePid), true);
    },
  },
  {
    name: "a pid that is not a positive whole number is dead, without throwing",
    run({ probe }, ctx) {
      ctx.equal(
        [0, -1, 1.5, Number.NaN].map((p) => probe.isAlive(p)),
        [false, false, false, false],
      );
    },
  },
]);

export const describeProbeConformance = (
  make: () => ProbeSubject | Promise<ProbeSubject>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(probeContract, make, api, o);
