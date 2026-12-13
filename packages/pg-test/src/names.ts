// Database names: every database the harness creates starts with `<prefix>_`, and its name says what it is
// and how old it is, so the stale sweep can decide from the name alone and never touches a foreign database.
//   template: <prefix>_t_<16 hex of the fingerprint>
//   clone:    <prefix>_c_<run start, base36 ms>_<6 base36 random>_w<pool slot>
import { type Random, randomInt } from "@keel-kit/base";
import { checkUnreserved, MAX_IDENTIFIER_BYTES } from "@keel-kit/pg-kit";
import { InvariantError } from "@keel-kit/result";

/** The longest harness prefix: a clone name adds at most 31 bytes and must stay within 63. */
export const MAX_PREFIX_BYTES = 32;

const SALT_RANDOM_CHARS = 6;
const MAX_SLOT_DIGITS = 4;

/** Checks the harness prefix: a lower-case identifier of at most 32 bytes that does not start with pg_. */
export function checkPrefix(prefix: string): string {
  return checkUnreserved(prefix, "the harness prefix", MAX_PREFIX_BYTES);
}

/** A run's salt: its start time and a random part, both base36. Every clone of the run carries it. */
export function newSalt(now: number, random: Random): string {
  let tail = "";
  for (let i = 0; i < SALT_RANDOM_CHARS; i++) tail += randomInt(random, 36).toString(36);
  return `${Math.floor(now).toString(36)}_${tail}`;
}

export function templateName(prefix: string, fingerprint: string): string {
  return `${prefix}_t_${fingerprint.slice(0, 16)}`;
}

/** A pool slot's clone. `slot` is VITEST_POOL_ID: 1 to maxWorkers, never held by two files at once. */
export function cloneName(prefix: string, salt: string, slot: string): string {
  if (!new RegExp(`^[1-9]\\d{0,${MAX_SLOT_DIGITS - 1}}$`).test(slot)) {
    throw new InvariantError("a pool slot is a whole number from 1 to 9999");
  }
  const name = `${prefix}_c_${salt}_w${slot}`;
  if (name.length > MAX_IDENTIFIER_BYTES) throw new InvariantError("a clone name exceeds 63 bytes");
  return name;
}

/** The databases of one run: the prefix every clone name of that run starts with. */
export function runPrefix(prefix: string, salt: string): string {
  return `${prefix}_c_${salt}_w`;
}

export type HarnessDatabase =
  | { kind: "template"; fingerprint: string }
  | { kind: "clone"; startedAt: number; salt: string };

/** What a database name says about it, or undefined when the harness with this prefix did not name it. */
export function parseDatabaseName(prefix: string, name: string): HarnessDatabase | undefined {
  if (!name.startsWith(`${prefix}_`)) return undefined;
  const rest = name.slice(prefix.length + 1);
  const template = /^t_([0-9a-f]{16})$/.exec(rest);
  if (template?.[1] !== undefined) return { kind: "template", fingerprint: template[1] };
  const clone = /^c_(([0-9a-z]{1,11})_[0-9a-z]{6})_w[1-9]\d{0,3}$/.exec(rest);
  if (clone?.[1] === undefined || clone[2] === undefined) return undefined;
  const startedAt = Number.parseInt(clone[2], 36);
  return Number.isSafeInteger(startedAt) ? { kind: "clone", startedAt, salt: clone[1] } : undefined;
}

/**
 * The comment the harness keeps on a template: its full fingerprint, whether the build finished, and when
 * a run last built or used it. It is written when the database is created, so even an interrupted build
 * carries an age.
 */
export interface TemplateMark {
  fingerprint: string;
  state: "building" | "ready";
  usedAt: number;
}

const MARK = /^keel-pg-test fingerprint=([0-9a-f]{64}) state=(building|ready) used=(\d{1,16})$/;

export function formatMark(m: TemplateMark): string {
  return `keel-pg-test fingerprint=${m.fingerprint} state=${m.state} used=${Math.floor(m.usedAt)}`;
}

export function parseMark(comment: string | null | undefined): TemplateMark | undefined {
  const m = MARK.exec(comment ?? "");
  if (m?.[1] === undefined || m[3] === undefined) return undefined;
  return {
    fingerprint: m[1],
    state: m[2] === "ready" ? "ready" : "building",
    usedAt: Number(m[3]),
  };
}

/**
 * Which of `names` the sweep may drop: databases this prefix named, of another run or another template,
 * older than `staleAfterMs` by their name (clones) or their mark (templates). A template without a readable
 * mark has no age and is left alone; the live template and this run's clones are never chosen.
 */
export function staleDatabases(o: {
  prefix: string;
  salt: string;
  template: string;
  now: number;
  staleAfterMs: number;
  databases: readonly { name: string; comment: string | null }[];
}): string[] {
  const out: string[] = [];
  for (const db of o.databases) {
    const parsed = parseDatabaseName(o.prefix, db.name);
    if (parsed === undefined || db.name === o.template) continue;
    if (parsed.kind === "clone") {
      if (parsed.salt !== o.salt && o.now - parsed.startedAt > o.staleAfterMs) out.push(db.name);
      continue;
    }
    const mark = parseMark(db.comment);
    if (mark !== undefined && o.now - mark.usedAt > o.staleAfterMs) out.push(db.name);
  }
  return out.toSorted();
}
