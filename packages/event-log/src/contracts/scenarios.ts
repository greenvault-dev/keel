// The seed scenarios: histories every reader must read back the same way, whatever its write path.
import { tombstone } from "../registry.ts";
import type { Head, TypedBody, Write } from "../types.ts";
import { note } from "./support.ts";

export const SEED_NAMES: readonly [
  "append",
  "supersede",
  "extend",
  "remove",
  "noop",
  "prune",
  "reset",
  "drop",
  "oversized",
  "producer_retry",
] = [
  "append",
  "supersede",
  "extend",
  "remove",
  "noop",
  "prune",
  "reset",
  "drop",
  "oversized",
  "producer_retry",
];
export type SeedName = (typeof SEED_NAMES)[number];

/** One step of a history. A write runs with the clock set to `at`. */
export type SeedStep =
  | {
      do: "write";
      at: number;
      writes: Write[];
      producer?: { id: string; batch: number };
    }
  | { do: "prune"; before: { at?: number; seq?: number } }
  | { do: "reset" }
  | { do: "drop" };

export interface SeedEntry {
  seq: number;
  pos: number;
  at: number;
  v: number;
  body: TypedBody;
  key?: string;
  rev?: number;
  field?: string;
}

export interface SeedScenario {
  readonly name: SeedName;
  readonly steps: readonly SeedStep[];
  /** The collapsed read of the whole scope afterwards, in seq order. */
  readonly entries: readonly SeedEntry[];
  /** The head fields the history fixes. */
  readonly head: Partial<Omit<Head, "epoch">>;
  /** The epoch afterwards differs from the epoch before the history. */
  readonly newEpoch: boolean;
}

const BIG = "x".repeat(5_000);
const REMOVED_K1: TypedBody = tombstone("k1");

export const SEED_SCENARIOS: readonly SeedScenario[] = [
  {
    name: "append",
    steps: [
      {
        do: "write",
        at: 1_000,
        writes: [
          { op: "append", body: note("a") },
          { op: "append", body: note("b") },
        ],
      },
      { do: "write", at: 2_000, writes: [{ op: "append", body: note("c") }] },
    ],
    entries: [
      { seq: 1, pos: 1, at: 1_000, v: 1, body: note("a") },
      { seq: 2, pos: 2, at: 1_000, v: 1, body: note("b") },
      { seq: 3, pos: 3, at: 2_000, v: 1, body: note("c") },
    ],
    head: { seq: 3, floor: 0, size: 3, gone: false },
    newEpoch: false,
  },
  {
    name: "supersede",
    steps: [
      { do: "write", at: 1_000, writes: [{ op: "upsert", key: "k1", body: note("one") }] },
      { do: "write", at: 2_000, writes: [{ op: "append", body: note("x") }] },
      { do: "write", at: 3_000, writes: [{ op: "upsert", key: "k1", body: note("two") }] },
      { do: "write", at: 4_000, writes: [{ op: "upsert", key: "k2", body: note("z") }] },
    ],
    entries: [
      { seq: 2, pos: 2, at: 2_000, v: 1, body: note("x") },
      { seq: 3, pos: 1, at: 3_000, v: 1, body: note("two"), key: "k1", rev: 2 },
      { seq: 4, pos: 4, at: 4_000, v: 1, body: note("z"), key: "k2", rev: 1 },
    ],
    head: { seq: 4, floor: 0, size: 3, gone: false },
    newEpoch: false,
  },
  {
    name: "extend",
    steps: [
      {
        do: "write",
        at: 1_000,
        writes: [{ op: "extend", key: "k", field: "text", body: note("Hel") }],
      },
      {
        do: "write",
        at: 2_000,
        writes: [{ op: "extend", key: "k", field: "text", body: note("lo") }],
      },
      { do: "write", at: 3_000, writes: [{ op: "append", body: note("after") }] },
    ],
    entries: [
      { seq: 2, pos: 1, at: 2_000, v: 1, body: note("Hello"), key: "k", rev: 2, field: "text" },
      { seq: 3, pos: 3, at: 3_000, v: 1, body: note("after") },
    ],
    head: { seq: 3, floor: 0, size: 2, gone: false },
    newEpoch: false,
  },
  {
    name: "remove",
    steps: [
      {
        do: "write",
        at: 1_000,
        writes: [
          { op: "upsert", key: "k1", body: note("a") },
          { op: "upsert", key: "k2", body: note("b") },
        ],
      },
      { do: "write", at: 2_000, writes: [{ op: "remove", key: "k1" }] },
    ],
    entries: [
      { seq: 2, pos: 2, at: 1_000, v: 1, body: note("b"), key: "k2", rev: 1 },
      { seq: 3, pos: 1, at: 2_000, v: 1, body: REMOVED_K1, key: "k1", rev: 2 },
    ],
    head: { seq: 3, floor: 0, size: 2, gone: false },
    newEpoch: false,
  },
  {
    name: "noop",
    steps: [
      { do: "write", at: 1_000, writes: [{ op: "upsert", key: "k", body: note("a") }] },
      { do: "write", at: 2_000, writes: [{ op: "upsert", key: "k", body: note("a") }] },
      { do: "write", at: 3_000, writes: [{ op: "remove", key: "absent" }] },
      {
        do: "write",
        at: 4_000,
        writes: [{ op: "extend", key: "k", field: "text", body: note("") }],
      },
      { do: "write", at: 5_000, writes: [{ op: "append", body: note("b") }] },
    ],
    entries: [
      { seq: 1, pos: 1, at: 1_000, v: 1, body: note("a"), key: "k", rev: 1 },
      { seq: 2, pos: 2, at: 5_000, v: 1, body: note("b") },
    ],
    head: { seq: 2, floor: 0, size: 2, gone: false },
    newEpoch: false,
  },
  {
    name: "prune",
    steps: [
      // A pruned keyed entry keeps its rev and pos: the key's next landing continues them.
      { do: "write", at: 1_000, writes: [{ op: "append", body: note("a") }] },
      { do: "write", at: 2_000, writes: [{ op: "upsert", key: "k", body: note("b") }] },
      { do: "write", at: 3_000, writes: [{ op: "upsert", key: "k", body: note("c") }] },
      { do: "write", at: 4_000, writes: [{ op: "append", body: note("d") }] },
      { do: "write", at: 4_500, writes: [{ op: "upsert", key: "j", body: note("e") }] },
      { do: "prune", before: { seq: 2 } },
      { do: "prune", before: { at: 4_000 } },
      { do: "write", at: 5_000, writes: [{ op: "upsert", key: "k", body: note("c") }] },
    ],
    entries: [
      { seq: 4, pos: 4, at: 4_000, v: 1, body: note("d") },
      { seq: 5, pos: 5, at: 4_500, v: 1, body: note("e"), key: "j", rev: 1 },
      { seq: 6, pos: 2, at: 5_000, v: 1, body: note("c"), key: "k", rev: 3 },
    ],
    head: { seq: 6, floor: 3, size: 3, gone: false },
    newEpoch: false,
  },
  {
    name: "reset",
    steps: [
      {
        do: "write",
        at: 1_000,
        writes: [
          { op: "append", body: note("a") },
          { op: "upsert", key: "k", body: note("b") },
        ],
      },
      { do: "reset" },
      { do: "write", at: 2_000, writes: [{ op: "append", body: note("c") }] },
    ],
    entries: [{ seq: 1, pos: 1, at: 2_000, v: 1, body: note("c") }],
    head: { seq: 1, floor: 0, size: 1, gone: false },
    newEpoch: true,
  },
  {
    name: "drop",
    steps: [
      { do: "write", at: 1_000, writes: [{ op: "append", body: note("a") }] },
      { do: "drop" },
    ],
    entries: [],
    head: { size: 0, gone: true },
    newEpoch: false,
  },
  {
    name: "oversized",
    steps: [
      { do: "write", at: 1_000, writes: [{ op: "append", body: note(BIG) }] },
      { do: "write", at: 2_000, writes: [{ op: "append", body: note("small") }] },
    ],
    entries: [
      { seq: 1, pos: 1, at: 1_000, v: 1, body: note(BIG) },
      { seq: 2, pos: 2, at: 2_000, v: 1, body: note("small") },
    ],
    head: { seq: 2, floor: 0, size: 2, gone: false },
    newEpoch: false,
  },
  {
    name: "producer_retry",
    steps: [
      {
        do: "write",
        at: 1_000,
        writes: [{ op: "append", body: note("a") }],
        producer: { id: "p", batch: 1 },
      },
      {
        do: "write",
        at: 2_000,
        writes: [{ op: "append", body: note("a") }],
        producer: { id: "p", batch: 1 },
      },
      {
        do: "write",
        at: 3_000,
        writes: [{ op: "append", body: note("b") }],
        producer: { id: "p", batch: 2 },
      },
      {
        do: "write",
        at: 4_000,
        writes: [{ op: "append", body: note("c") }],
        producer: { id: "p", batch: 1 },
      },
    ],
    entries: [
      { seq: 1, pos: 1, at: 1_000, v: 1, body: note("a") },
      { seq: 2, pos: 2, at: 3_000, v: 1, body: note("b") },
    ],
    head: { seq: 2, floor: 0, size: 2, gone: false },
    newEpoch: false,
  },
];
