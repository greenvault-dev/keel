// What a session owns: typed claims on processes, resources, locks and directories, and the record that
// carries them between calls. A claim is what teardown may stop; anything without one is never touched.
import { createHash } from "node:crypto";
import { assertNever } from "@keel-kit/result";
import { z } from "zod";

/**
 * One thing a session holds. A `process` claim names a group leader the session started; it is stopped
 * only while the pid still runs the command line whose argvSig it recorded. A `resource` is stopped
 * through its type's Stopper, and only when the session started it (`startedByUs`) and no other session
 * still holds it. A `lock` is released by its token, a `dir` removed (kept after a failed teardown when
 * `keepOnFailure`).
 */
export type Claim<T extends string> =
  | { kind: "process"; name: string; pid: number; pgid: number; argvSig: string }
  | { kind: "resource"; type: T; id: string; startedByUs: boolean }
  | { kind: "lock"; path: string; token: string }
  | { kind: "dir"; path: string; keepOnFailure: boolean };

export type ProcessClaim = Extract<Claim<string>, { kind: "process" }>;
export type ResourceClaim<T extends string> = Extract<Claim<T>, { kind: "resource" }>;
export type LockClaim = Extract<Claim<string>, { kind: "lock" }>;
export type DirClaim = Extract<Claim<string>, { kind: "dir" }>;

/**
 * A session's ownership record. `ownerPid` is the process whose death ends the session (unless `keep`);
 * `lastTouch` plus `ttlMs` is the idle deadline, refreshed on every call. Times are epoch milliseconds.
 */
export interface OwnedRecord<T extends string> {
  session: string;
  ownerPid: number;
  startedAt: number;
  lastTouch: number;
  ttlMs: number;
  keep: boolean;
  claims: Claim<T>[];
}

/** The idle TTL of a session that names none: 30 minutes, refreshed on every call. */
export const DEFAULT_TTL_MS: number = 30 * 60_000;

/**
 * The signature of a command line: 16 hex digits of the SHA-256 of its words joined by single spaces.
 * Compare it with `argvSig(proc.cmd)` of a process-table row: ps prints a process's argv the same way, so
 * a reused pid running anything else never matches.
 */
export function argvSig(commandLine: string): string {
  const words = commandLine.trim().split(/\s+/).join(" ");
  return createHash("sha256").update(words, "utf8").digest("hex").slice(0, 16);
}

/**
 * The claim on a group leader started as `cmd args`. Name it for people (`what` in reports and logs show
 * the name, never the command line, which may carry tokens). The leader must keep that argv: a shell
 * that execs its last command shows the new program in ps, so claim the program itself.
 */
export function processClaim(
  name: string,
  leader: { readonly pid: number; readonly pgid: number },
  cmd: string,
  args: readonly string[],
): ProcessClaim {
  return {
    kind: "process",
    name,
    pid: leader.pid,
    pgid: leader.pgid,
    argvSig: argvSig([cmd, ...args].join(" ")),
  };
}

/** The key that identifies a claim within a record (two claims with one key are one claim). */
export function claimKey(c: Claim<string>): string {
  switch (c.kind) {
    case "process":
      return `process:${c.pid}:${c.argvSig}`;
    case "resource":
      return `resource:${c.type}:${c.id}`;
    case "lock":
      return `lock:${c.path}`;
    case "dir":
      return `dir:${c.path}`;
    default:
      return assertNever(c, "Claim");
  }
}

/** What a report and a log line call a claim: never a command line, a token or another secret. */
export function claimWhat(c: Claim<string>): string {
  switch (c.kind) {
    case "process":
      return `process ${c.name}`;
    case "resource":
      return `${c.type} ${c.id}`;
    case "lock":
      return `lock ${c.path}`;
    case "dir":
      return `dir ${c.path}`;
    default:
      return assertNever(c, "Claim");
  }
}

const pid = z.number().int().positive();

/** The stored form of a claim; resource types are checked by the reader against its own list. */
export const claimSchema: z.ZodType<Claim<string>> = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("process"),
    name: z.string(),
    pid,
    pgid: pid,
    argvSig: z.string(),
  }),
  z.object({
    kind: z.literal("resource"),
    type: z.string(),
    id: z.string(),
    startedByUs: z.boolean(),
  }),
  z.object({ kind: z.literal("lock"), path: z.string(), token: z.string() }),
  z.object({ kind: z.literal("dir"), path: z.string(), keepOnFailure: z.boolean() }),
]);

/** The stored form of an OwnedRecord. */
export const ownedRecordSchema: z.ZodType<OwnedRecord<string>> = z.object({
  session: z.string(),
  ownerPid: pid,
  startedAt: z.number(),
  lastTouch: z.number(),
  ttlMs: z.number().positive(),
  keep: z.boolean(),
  claims: z.array(claimSchema),
});

/**
 * The claim on a group leader that just started, signed from what the process table shows for its pid
 * (a shebang script shows its interpreter, so the spawned argv would not match). Falls back to the
 * spawned argv when the table has no row for it (it already exited).
 */
export function claimRunning(
  name: string,
  leader: { readonly pid: number; readonly pgid: number },
  procs: readonly { readonly pid: number; readonly cmd: string }[],
  cmd: string,
  args: readonly string[],
): ProcessClaim {
  const row = procs.find((p) => p.pid === leader.pid);
  const claim = processClaim(name, leader, cmd, args);
  return row === undefined ? claim : { ...claim, argvSig: argvSig(row.cmd) };
}
