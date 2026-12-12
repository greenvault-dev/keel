// The holder record: who holds a lock, written as holder.json inside the lock directory.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

/** Who holds a lock. Written at 0600 by temp file plus rename; progress is the file's mtime, not a field. */
export interface LockHolder {
  readonly pid: number;
  readonly host: string;
  /** Minted once per process; tells a restarted process apart from the one that held the same pid. */
  readonly instanceId: string;
  /** Epoch ms on the holder's clock. */
  readonly startedAt: number;
  /** Minted per acquire; release, heartbeat and setChild act only while the record carries it. */
  readonly token: string;
  /** A short description of what is locked, such as a redacted target host; never a URL or a secret. */
  readonly label?: string;
  /** A child that keeps the lock alive after the holder itself died. */
  readonly childPid?: number;
}

/**
 * The file schema. Unknown keys are stripped, never rejected: a record written by a later release that
 * adds a field must stay readable, or an older reader would judge a live lock orphaned.
 */
export const LockHolderSchema: z.ZodType<LockHolder> = z.object({
  pid: z.number().int().positive(),
  host: z.string().min(1),
  instanceId: z.string().min(1),
  startedAt: z.number().finite(),
  token: z.string().min(1),
  label: z.string().exactOptional(),
  childPid: z.number().int().positive().exactOptional(),
});

/** The record's file name inside the lock directory. */
export const HOLDER_FILE = "holder.json";

/** Parses a record's text; undefined for anything that is not a valid record. */
export function parseHolder(text: string): LockHolder | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return undefined;
  }
  const parsed = LockHolderSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

/** The holder of the lock at path, or undefined when there is none or its record cannot be read. Never throws. */
export function readHolder(path: string): LockHolder | undefined {
  try {
    return parseHolder(readFileSync(join(path, HOLDER_FILE), "utf8"));
  } catch {
    return undefined;
  }
}

const MAX_DATE_MS = 8.64e15;

/** One line for a "waiting on" message: `pid 123 (child 456) on <host> since <ISO time>, <label>`. */
export function describeHolder(h: LockHolder): string {
  const child = h.childPid === undefined ? "" : ` (child ${String(h.childPid)})`;
  // toISOString throws outside the Date range; a record from a broken clock still describes.
  const since =
    Math.abs(h.startedAt) <= MAX_DATE_MS
      ? new Date(h.startedAt).toISOString()
      : String(h.startedAt);
  const label = h.label === undefined || h.label === "" ? "" : `, ${h.label}`;
  return `pid ${String(h.pid)}${child} on ${h.host} since ${since}${label}`;
}
