// agent-contract/testing/snapshot (neutral, pure): an engine's contract snapshot, its stable text form and
// the structured diff of two snapshots. agent-conformance gates pin bumps on it; the backends' probes write it.
// Not a seam, and never imports contract-kit.
import { type Json, jsonEqual } from "@keel-kit/base";
import { z } from "zod";
import { JsonSchema } from "../schemas.ts";

/**
 * What a probe records of an engine at one version: named sections (control subtypes, tool catalog, enums,
 * limits, ...), each a record of keys to JSON values.
 */
export interface ContractSnapshot {
  engine: string;
  version: string;
  sections: Record<string, Record<string, Json>>;
}

/**
 * A JSON value kept exactly as given: z.json() would drop a nested `__proto__` key (an engine's tool schema
 * may hold one), and the re-read file would then differ from the live snapshot forever.
 */
const VerbatimJson: z.ZodType<Json> = z.custom<Json>((v) => JsonSchema.safeParse(v).success, {
  message: "not a JSON value",
});
/** A record whose keys stay verbatim, `__proto__` included. */
const verbatimRecord = <V>(value: z.ZodType<V>): z.ZodType<Record<string, V>> =>
  z.custom<Record<string, V>>(
    (v) =>
      typeof v === "object" &&
      v !== null &&
      !Array.isArray(v) &&
      Object.values(v).every((x) => value.safeParse(x).success),
    { message: "not a record of the expected values" },
  );

export const ContractSnapshotSchema: z.ZodType<ContractSnapshot> = z.object({
  engine: z.string().min(1),
  version: z.string().min(1),
  sections: verbatimRecord(verbatimRecord(VerbatimJson)),
});

export interface SnapshotEntry {
  section: string;
  key: string;
  value: Json;
}
export interface SnapshotChange {
  section: string;
  key: string;
  from: Json;
  to: Json;
}
/** Every difference, each list sorted by section, then key. Values compare as JSON, key order ignored. */
export interface SnapshotDiff {
  engine?: { from: string; to: string };
  version?: { from: string; to: string };
  added: SnapshotEntry[];
  removed: SnapshotEntry[];
  changed: SnapshotChange[];
}

const byName = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const order = (a: { section: string; key: string }, b: { section: string; key: string }): number =>
  byName(a.section, b.section) || byName(a.key, b.key);

/** Flat (section, key, value) rows of a snapshot. */
function rows(s: ContractSnapshot): Map<string, SnapshotEntry> {
  const out = new Map<string, SnapshotEntry>();
  for (const [section, entries] of Object.entries(s.sections))
    for (const [key, value] of Object.entries(entries))
      if (value !== undefined) out.set(JSON.stringify([section, key]), { section, key, value });
  return out;
}

/** What changed from the committed snapshot to the live one. */
export function diffSnapshot(committed: ContractSnapshot, live: ContractSnapshot): SnapshotDiff {
  const before = rows(committed);
  const after = rows(live);
  const added: SnapshotEntry[] = [];
  const removed: SnapshotEntry[] = [];
  const changed: SnapshotChange[] = [];
  for (const [id, row] of after) {
    const old = before.get(id);
    if (old === undefined) added.push(row);
    else if (!jsonEqual(old.value, row.value))
      changed.push({ section: row.section, key: row.key, from: old.value, to: row.value });
  }
  for (const [id, row] of before) if (!after.has(id)) removed.push(row);
  const diff: SnapshotDiff = {
    added: added.toSorted(order),
    removed: removed.toSorted(order),
    changed: changed.toSorted(order),
  };
  if (committed.engine !== live.engine) diff.engine = { from: committed.engine, to: live.engine };
  if (committed.version !== live.version)
    diff.version = { from: committed.version, to: live.version };
  return diff;
}

/** True when the two snapshots agree in engine, version and every value. */
export function isEmptyDiff(d: SnapshotDiff): boolean {
  return (
    d.engine === undefined &&
    d.version === undefined &&
    d.added.length === 0 &&
    d.removed.length === 0 &&
    d.changed.length === 0
  );
}

// Private copy: file-store derives the same key-sorted JSON text. base, the owner of Json and jsonEqual,
// should own one stable stringify that both use; until it does, this is the only copy in this package.
/**
 * JSON with object keys sorted at every depth; undefined fields are dropped as JSON.stringify drops them.
 * Sorted objects are built with defineProperty, so a `__proto__` key stays an own key and is written.
 */
function sortedJson(value: unknown, indent?: number): string {
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sort);
    if (typeof v !== "object" || v === null) return v;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v).toSorted(byName))
      Object.defineProperty(out, k, {
        value: sort(Reflect.get(v, k)),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    return out;
  };
  return JSON.stringify(sort(value), null, indent) ?? "null";
}

/**
 * The diff as stable lines, empty when there is nothing: `engine: a -> b`, `version: a -> b`, then
 * `+ [section] key: value`, `- [section] key: value` and `~ [section] key: from -> to`, in that order.
 */
export function formatDiff(d: SnapshotDiff): string {
  const lines: string[] = [];
  if (d.engine !== undefined) lines.push(`engine: ${d.engine.from} -> ${d.engine.to}`);
  if (d.version !== undefined) lines.push(`version: ${d.version.from} -> ${d.version.to}`);
  for (const e of d.added) lines.push(`+ [${e.section}] ${e.key}: ${sortedJson(e.value)}`);
  for (const e of d.removed) lines.push(`- [${e.section}] ${e.key}: ${sortedJson(e.value)}`);
  for (const c of d.changed)
    lines.push(`~ [${c.section}] ${c.key}: ${sortedJson(c.from)} -> ${sortedJson(c.to)}`);
  return lines.length === 0 ? "" : `${lines.join("\n")}\n`;
}

/** The stable text of a snapshot file: keys sorted at every depth, two-space indent, one final newline. */
export function formatSnapshot(s: ContractSnapshot): string {
  return `${sortedJson(s, 2)}\n`;
}
