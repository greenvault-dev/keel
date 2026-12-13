// The reader and store contracts. The reader cases drive SEED_SCENARIOS through the implementation's
// own write path; the store contract runs them against the store itself and adds the writer rules.
import type { FakeClock } from "@keel-kit/base/testing/clock";
import {
  type CaseContext,
  type Contract,
  type ContractCase,
  defineContract,
} from "@keel-kit/contract-kit";
import { isInvariantError } from "@keel-kit/result";
import { isEpoch } from "../cursor.ts";
import { MAX_NAME_BYTES } from "../page.ts";
import { isTombstone } from "../registry.ts";
import type {
  Entry,
  LogReader,
  LogStore,
  StoreConfig,
  TypedBody,
  Write,
  WriteOutcome,
} from "../types.ts";
import { SEED_SCENARIOS, type SeedScenario, type SeedStep } from "./scenarios.ts";
import { ALL, contractConfig, deferred, note, plain } from "./support.ts";

/** A reader under test and the implementation's own way to make a history happen. */
export interface LogReaderSubject {
  readonly reader: LogReader;
  /** Applies one step through the implementation's write path, on the clock it was configured with. */
  apply(scope: string, step: SeedStep): Promise<void>;
}

/** Builds a fresh subject on the given configuration: its clock and versionOf are the contract's. */
export type LogReaderFactory = (
  cfg: StoreConfig<TypedBody>,
) => LogReaderSubject | Promise<LogReaderSubject>;

/** Builds a fresh store on the given configuration. */
export type LogStoreFactory = (cfg: StoreConfig<TypedBody>) => LogStore | Promise<LogStore>;

const SCOPE = "contract-scope";

/** Applies a seed step to a store directly. */
export async function applyToStore(store: LogStore, scope: string, s: SeedStep): Promise<void> {
  switch (s.do) {
    case "write":
      await store.write(
        scope,
        s.writes,
        s.producer === undefined ? undefined : { producer: s.producer },
      );
      return;
    case "prune":
      await store.prune(scope, s.before);
      return;
    case "reset":
      await store.resetScope(scope);
      return;
    case "drop":
      await store.dropScope(scope);
      return;
  }
}

async function seed(
  subject: LogReaderSubject,
  clock: FakeClock,
  scenario: SeedScenario,
): Promise<string> {
  const before = await subject.reader.head(SCOPE);
  for (const s of scenario.steps) {
    if (s.do === "write") clock.set(s.at);
    await subject.apply(SCOPE, s);
  }
  return before.epoch;
}

/** Reads the whole scope one entry per page, following `more`. */
async function readByOnes(reader: LogReader, scope: string): Promise<Entry[]> {
  const out: Entry[] = [];
  let after = 0;
  for (let i = 0; i < 1_000; i += 1) {
    const page = await reader.read(scope, after, { limit: 1, maxBytes: ALL.maxBytes });
    out.push(...page.entries);
    const last = page.entries.at(-1);
    if (!page.more || last === undefined) return out;
    after = last.seq;
  }
  return out;
}

/** Walks window() backwards one entry per page. */
async function windowByOnes(reader: LogReader, scope: string): Promise<Entry[]> {
  const out: Entry[] = [];
  let beforePos: number | undefined;
  for (let i = 0; i < 1_000; i += 1) {
    const page = await reader.window(scope, {
      ...(beforePos === undefined ? {} : { beforePos }),
      limit: 1,
      maxBytes: ALL.maxBytes,
    });
    out.unshift(...page.entries);
    const first = page.entries[0];
    if (!page.more || first === undefined) return out;
    beforePos = first.pos;
  }
  return out;
}

function scenarioCase(scenario: SeedScenario): ContractCase<LogReaderFactory> {
  return {
    name: `seed ${scenario.name}: collapsed reads, windows and head`,
    async run(factory, ctx) {
      const { cfg, clock } = contractConfig();
      const subject = await factory(cfg);
      const epochBefore = await seed(subject, clock, scenario);
      const { reader } = subject;
      const page = await reader.read(SCOPE, 0, ALL);
      ctx.equal(page.entries.map(plain), scenario.entries, "collapsed read in seq order");
      ctx.equal(page.more, false, "more");
      const head = await reader.head(SCOPE);
      const fixed: Record<string, unknown> = {};
      for (const k of Object.keys(scenario.head)) fixed[k] = Reflect.get(head, k);
      ctx.equal(fixed, scenario.head, "head");
      ctx.equal(page.head, head, "page head");
      ctx.equal(isEpoch(head.epoch), true, "epoch form");
      ctx.equal(head.epoch !== epochBefore, scenario.newEpoch, "epoch changed");
      ctx.equal(
        (await readByOnes(reader, SCOPE)).map(plain),
        scenario.entries,
        "read page by page",
      );
      const shown = scenario.entries
        .filter((e) => !isTombstone(e.body))
        .toSorted((a, b) => a.pos - b.pos);
      ctx.equal(
        (await reader.window(SCOPE, ALL)).entries.map(plain),
        shown,
        "window, oldest first",
      );
      ctx.equal(
        (await windowByOnes(reader, SCOPE)).map(plain),
        shown,
        "window paged backwards by pos",
      );
    },
  };
}

const readerCases: ContractCase<LogReaderFactory>[] = [
  ...SEED_SCENARIOS.map(scenarioCase),
  {
    name: "a page holds one entry even when it exceeds maxBytes",
    async run(factory, ctx) {
      const { cfg, clock } = contractConfig();
      const subject = await factory(cfg);
      const scenario = SEED_SCENARIOS.find((s) => s.name === "oversized");
      if (scenario === undefined) throw new Error("oversized scenario missing");
      await seed(subject, clock, scenario);
      const page = await subject.reader.read(SCOPE, 0, { limit: 10, maxBytes: 10 });
      ctx.equal(
        page.entries.map((e) => e.seq),
        [1],
        "read",
      );
      ctx.equal(page.more, true, "read more");
      const win = await subject.reader.window(SCOPE, { limit: 10, maxBytes: 10 });
      ctx.equal(
        win.entries.map((e) => e.seq),
        [2],
        "window",
      );
      ctx.equal(win.more, true, "window more");
      const small = await subject.reader.read(SCOPE, 1, { limit: 10, maxBytes: 10 });
      ctx.equal(
        small.entries.map((e) => e.seq),
        [2],
        "the next page",
      );
      ctx.equal(small.more, false, "the next page has no more");
    },
  },
  {
    name: "a scope never written reads empty at seq 0",
    async run(factory, ctx) {
      const { cfg } = contractConfig();
      const subject = await factory(cfg);
      const page = await subject.reader.read("contract-empty", 0, ALL);
      ctx.equal(page.entries, [], "entries");
      ctx.equal(
        { ...page.head, epoch: "" },
        { epoch: "", seq: 0, floor: 0, size: 0, gone: false },
        "head",
      );
    },
  },
];

const asReaderFactory =
  (factory: LogStoreFactory): LogReaderFactory =>
  async (cfg) => {
    const store = await factory(cfg);
    return { reader: store, apply: (scope, s) => applyToStore(store, scope, s) };
  };

function landed(o: WriteOutcome): Extract<WriteOutcome, { status: "landed" }> {
  if (o.status !== "landed") throw new Error(`expected landed, got ${o.status}`);
  return o;
}

async function rejects(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  return undefined;
}

/**
 * How a store method refused a call: "InvariantError" when its promise rejected with one. A method returns
 * a promise, so a bug in the call is a rejection; a synchronous throw escapes a caller's `.catch`.
 */
async function refusal(call: () => Promise<unknown>): Promise<string> {
  let p: Promise<unknown>;
  try {
    p = call();
  } catch (e) {
    return `threw synchronously instead of rejecting (${isInvariantError(e) ? "InvariantError" : "another error"})`;
  }
  const e = await rejects(p);
  if (e === undefined) return "resolved";
  return isInvariantError(e)
    ? "InvariantError"
    : `rejected with another error: ${e instanceof Error ? e.message : JSON.stringify(e)}`;
}

async function freshStore(
  factory: LogStoreFactory,
): Promise<{ store: LogStore; clock: FakeClock }> {
  const { cfg, clock } = contractConfig();
  return { store: await factory(cfg), clock };
}

const writerCases: ContractCase<LogStoreFactory>[] = [
  {
    name: "seqs are dense and a no-op takes none",
    async run(factory, ctx) {
      const { store } = await freshStore(factory);
      const first = landed(
        await store.write(SCOPE, [
          { op: "append", body: note("a") },
          { op: "upsert", key: "k", body: note("b") },
        ]),
      );
      ctx.equal([first.from, first.seqs, first.head.seq], [0, [1, 2], 2], "first batch");
      const same = landed(await store.write(SCOPE, [{ op: "upsert", key: "k", body: note("b") }]));
      ctx.equal(
        [same.from, same.seqs, same.head.seq, same.changes],
        [2, [null], 2, []],
        "equal upsert",
      );
      const absent = landed(await store.write(SCOPE, [{ op: "remove", key: "absent" }]));
      ctx.equal([absent.seqs, absent.head.seq], [[null], 2], "remove of an absent key");
      const next = landed(await store.write(SCOPE, [{ op: "append", body: note("c") }]));
      ctx.equal([next.from, next.seqs, next.head.seq], [2, [3], 3], "the next landing");
    },
  },
  {
    name: "an extend concatenates, reports a delta and keeps pos",
    async run(factory, ctx) {
      const { store } = await freshStore(factory);
      const one = landed(
        await store.write(SCOPE, [{ op: "extend", key: "k", field: "text", body: note("ab") }]),
      );
      ctx.equal(
        one.changes.map((c) => c.kind),
        ["entry"],
        "first landing is an entry",
      );
      const two = landed(
        await store.write(SCOPE, [{ op: "extend", key: "k", field: "text", body: note("cd") }]),
      );
      ctx.equal(
        two.changes,
        [
          {
            kind: "delta",
            key: "k",
            seq: 2,
            at: 1_000,
            v: 1,
            rev: 2,
            field: "text",
            body: note("cd"),
          },
        ],
        "delta",
      );
      const empty = landed(
        await store.write(SCOPE, [{ op: "extend", key: "k", field: "text", body: note("") }]),
      );
      ctx.equal(empty.seqs, [null], "an empty extend is a no-op");
      const page = await store.read(SCOPE, 0, ALL);
      ctx.equal(
        page.entries.map(plain),
        [{ seq: 2, pos: 1, at: 1_000, v: 1, body: note("abcd"), key: "k", rev: 2, field: "text" }],
        "read",
      );
    },
  },
  {
    name: "a key written twice in one batch lands only its last version",
    async run(factory, ctx) {
      const { store } = await freshStore(factory);
      const o = landed(
        await store.write(SCOPE, [
          { op: "upsert", key: "k", body: note("a") },
          { op: "append", body: note("x") },
          { op: "upsert", key: "k", body: note("b") },
        ]),
      );
      ctx.equal(o.seqs, [null, 1, 2], "seqs");
      ctx.equal(
        o.changes.map((c) => (c.kind === "entry" ? c.entry.seq : c.seq)),
        [1, 2],
        "changes",
      );
      const page = await store.read(SCOPE, 0, ALL);
      ctx.equal(
        page.entries.map(plain),
        [
          { seq: 1, pos: 1, at: 1_000, v: 1, body: note("x") },
          { seq: 2, pos: 2, at: 1_000, v: 1, body: note("b"), key: "k", rev: 1 },
        ],
        "read",
      );
    },
  },
  {
    name: "a remove writes a tombstone and a later upsert keeps pos and raises rev",
    async run(factory, ctx) {
      const { store } = await freshStore(factory);
      await store.write(SCOPE, [{ op: "upsert", key: "k", body: note("a") }]);
      const removed = landed(await store.write(SCOPE, [{ op: "remove", key: "k" }]));
      const change = removed.changes[0];
      ctx.equal(
        change?.kind === "entry"
          ? [isTombstone(change.entry.body), change.entry.rev, change.entry.pos]
          : [],
        [true, 2, 1],
        "tombstone change",
      );
      await store.write(SCOPE, [{ op: "upsert", key: "k", body: note("b") }]);
      const page = await store.read(SCOPE, 0, ALL);
      ctx.equal(
        page.entries.map(plain),
        [{ seq: 3, pos: 1, at: 1_000, v: 1, body: note("b"), key: "k", rev: 3 }],
        "read",
      );
    },
  },
  {
    name: "a producer batch at or below the last landed is a duplicate",
    async run(factory, ctx) {
      const { store } = await freshStore(factory);
      const w = [{ op: "append" as const, body: note("a") }];
      ctx.equal(
        (await store.write(SCOPE, w, { producer: { id: "p", batch: 5 } })).status,
        "landed",
        "5",
      );
      const again = await store.write(SCOPE, w, { producer: { id: "p", batch: 5 } });
      ctx.equal(again.status === "duplicate" ? again.head.seq : -1, 1, "5 again");
      ctx.equal(
        (await store.write(SCOPE, w, { producer: { id: "p", batch: 4 } })).status,
        "duplicate",
        "4",
      );
      ctx.equal(
        landed(await store.write(SCOPE, w, { producer: { id: "p", batch: 6 } })).seqs,
        [2],
        "6",
      );
      ctx.equal(
        landed(await store.write(SCOPE, w, { producer: { id: "q", batch: 1 } })).seqs,
        [3],
        "q",
      );
      const planned: string[] = [];
      const viaPlan = await store.writeWith(
        SCOPE,
        async () => {
          planned.push("called");
          return w;
        },
        { producer: { id: "p", batch: 6 } },
      );
      ctx.equal([viaPlan.status, planned], ["duplicate", []], "writeWith skips the plan");
    },
  },
  {
    name: "an empty producer batch takes no seq and still records the batch",
    async run(factory, ctx) {
      const { store } = await freshStore(factory);
      await store.write(SCOPE, [{ op: "append", body: note("a") }]);
      const empty = landed(await store.write(SCOPE, [], { producer: { id: "p", batch: 1 } }));
      ctx.equal(
        [empty.from, empty.seqs, empty.head.seq, empty.changes],
        [1, [], 1, []],
        "landed at the head",
      );
      ctx.equal(
        (await store.write(SCOPE, [], { producer: { id: "p", batch: 1 } })).status,
        "duplicate",
        "the retry",
      );
      const w = [{ op: "append" as const, body: note("b") }];
      ctx.equal(
        (await store.write(SCOPE, w, { producer: { id: "p", batch: 1 } })).status,
        "duplicate",
        "a write under the recorded batch",
      );
    },
  },
  {
    name: "writes to a dropped scope return scope_gone",
    async run(factory, ctx) {
      const { store } = await freshStore(factory);
      await store.write(SCOPE, [{ op: "append", body: note("a") }]);
      await store.dropScope(SCOPE);
      ctx.equal(
        (await store.write(SCOPE, [{ op: "append", body: note("b") }])).status,
        "scope_gone",
        "write",
      );
      const planned: string[] = [];
      const viaPlan = await store.writeWith(SCOPE, async () => {
        planned.push("called");
        return [];
      });
      ctx.equal([viaPlan.status, planned], ["scope_gone", []], "writeWith");
      ctx.equal((await store.resetScope(SCOPE)).gone, true, "a reset does not revive it");
      ctx.equal((await store.head(SCOPE)).gone, true, "head");
    },
  },
  {
    name: "writes to one scope wait on each other; other scopes do not, and writeWith sees the committed value",
    async run(factory, ctx) {
      const { store } = await freshStore(factory);
      const entered = deferred();
      const gate = deferred();
      const first = store.writeWith(SCOPE, async () => {
        entered.resolve();
        await gate.promise;
        return [{ op: "upsert", key: "k", body: note("first") }];
      });
      await entered.promise;
      let secondDone = false;
      let seen: TypedBody | undefined;
      const second = store
        .writeWith(SCOPE, async (get) => {
          seen = (await get("k"))?.body;
          return [{ op: "upsert", key: "k", body: note("second") }];
        })
        .finally(() => {
          secondDone = true;
        });
      const other = landed(
        await store.write("contract-other", [{ op: "append", body: note("o") }]),
      );
      ctx.equal(other.seqs, [1], "another scope lands while the first is held");
      ctx.equal(secondDone, false, "the second write to the held scope waits");
      gate.resolve();
      ctx.equal(landed(await first).seqs, [1], "first");
      ctx.equal(landed(await second).seqs, [2], "second");
      ctx.equal(seen, note("first"), "the plan saw the committed value");
    },
  },
  {
    name: "writing a reserved or unregistered type throws InvariantError",
    async run(factory, ctx) {
      const { store } = await freshStore(factory);
      const reserved: TypedBody = { type: "log.removed" };
      const unknown: TypedBody = { type: "test.unregistered" };
      const unknownText = { type: "test.unregistered", text: "x" };
      ctx.equal(
        isInvariantError(await rejects(store.write(SCOPE, [{ op: "append", body: reserved }]))),
        true,
        "log.",
      );
      ctx.equal(
        isInvariantError(
          await rejects(store.write(SCOPE, [{ op: "upsert", key: "k", body: unknown }])),
        ),
        true,
        "unregistered",
      );
      ctx.equal(
        isInvariantError(
          await rejects(
            store.write(SCOPE, [
              { op: "upsert", key: "k", body: unknown },
              { op: "upsert", key: "k", body: note("registered") },
            ]),
          ),
        ),
        true,
        "unregistered, superseded later in the batch",
      );
      ctx.equal(
        isInvariantError(
          await rejects(
            store.write(SCOPE, [
              { op: "extend", key: "j", field: "text", body: unknownText },
              { op: "remove", key: "j" },
            ]),
          ),
        ),
        true,
        "unregistered, removed later in the batch",
      );
      ctx.equal((await store.head(SCOPE)).seq, 0, "nothing landed");
    },
  },
  {
    name: "a scope, key or producer id that is empty, too long or holds U+0000 or a lone surrogate throws InvariantError",
    async run(factory, ctx) {
      const { store } = await freshStore(factory);
      const longest = "é".repeat(MAX_NAME_BYTES / 2);
      const bad: [string, string][] = [
        ["empty", ""],
        ["one byte over MAX_NAME_BYTES", `${longest}x`],
        ["U+0000", "a\u0000b"],
        ["a lone surrogate", "a\uD800b"],
      ];
      const add = [{ op: "append", body: note("a") }] as const;
      for (const [what, name] of bad) {
        const refused = async (label: string, call: () => Promise<unknown>): Promise<void> =>
          ctx.equal(await refusal(call), "InvariantError", `${label}, ${what}`);
        await refused("read", () => store.read(name, 0, ALL));
        await refused("window", () => store.window(name, ALL));
        await refused("head", () => store.head(name));
        await refused("write", () => store.write(name, add));
        await refused("writeWith", () => store.writeWith(name, async () => add));
        await refused("prune", () => store.prune(name, { seq: 1 }));
        await refused("resetScope", () => store.resetScope(name));
        await refused("dropScope", () => store.dropScope(name));
        await refused("an upsert key", () =>
          store.write(SCOPE, [{ op: "upsert", key: name, body: note("k") }]),
        );
        await refused("a remove key", () => store.write(SCOPE, [{ op: "remove", key: name }]));
        await refused("a writeWith get", () =>
          store.writeWith(SCOPE, async (get) => {
            await get(name);
            return add;
          }),
        );
        await refused("a producer id", () =>
          store.write(SCOPE, add, { producer: { id: name, batch: 1 } }),
        );
      }
      ctx.equal((await store.head(SCOPE)).seq, 0, "nothing landed");
      const kept = landed(
        await store.write(longest, [{ op: "upsert", key: longest, body: note(longest) }], {
          producer: { id: longest, batch: 1 },
        }),
      );
      ctx.equal(kept.seqs, [1], "names of exactly MAX_NAME_BYTES land");
      ctx.equal(
        (await store.read(longest, 0, ALL)).entries.map((e) => e.key),
        [longest],
        "and read back",
      );
    },
  },
  {
    name: "a body string or property name holding U+0000 or a lone surrogate throws InvariantError",
    async run(factory, ctx) {
      const { store } = await freshStore(factory);
      const nul = { type: "test.note", text: "a\u0000b" };
      const lone = { type: "test.note", text: "a\uDC00" };
      const nulName = { type: "test.note", text: "x", ["k\u0000"]: "v" };
      const nested = { type: "test.note", text: "x", list: [{ deep: "\uD800" }] };
      const cases: [string, Write][] = [
        ["U+0000 in an append", { op: "append", body: nul }],
        ["a lone surrogate in an upsert", { op: "upsert", key: "k", body: lone }],
        ["U+0000 in a property name", { op: "append", body: nulName }],
        ["a lone surrogate deep in a list", { op: "append", body: nested }],
        ["U+0000 in extended text", { op: "extend", key: "e", field: "text", body: nul }],
      ];
      for (const [what, w] of cases) {
        ctx.equal(await refusal(() => store.write(SCOPE, [w])), "InvariantError", what);
      }
      ctx.equal((await store.head(SCOPE)).seq, 0, "nothing landed");
      const fine = landed(await store.write(SCOPE, [{ op: "append", body: note("😀 é \u0001") }]));
      ctx.equal(fine.seqs, [1], "paired surrogates and other control characters land");
    },
  },
  {
    name: "a fractional or non-finite seq, pos or time bound throws InvariantError",
    async run(factory, ctx) {
      const { store } = await freshStore(factory);
      await store.write(SCOPE, [
        { op: "append", body: note("a") },
        { op: "append", body: note("b") },
      ]);
      const page = { limit: 10, maxBytes: ALL.maxBytes };
      const refused: [string, () => Promise<unknown>][] = [
        ["read after 0.5", () => store.read(SCOPE, 0.5, page)],
        ["read after NaN", () => store.read(SCOPE, Number.NaN, page)],
        ["read after Infinity", () => store.read(SCOPE, Number.POSITIVE_INFINITY, page)],
        ["window beforePos 1.5", () => store.window(SCOPE, { ...page, beforePos: 1.5 })],
        ["window beforePos NaN", () => store.window(SCOPE, { ...page, beforePos: Number.NaN })],
        ["prune before.seq 1.5", () => store.prune(SCOPE, { seq: 1.5 })],
        ["prune before.seq NaN", () => store.prune(SCOPE, { seq: Number.NaN })],
        ["prune before.at NaN", () => store.prune(SCOPE, { at: Number.NaN })],
        ["prune before.at Infinity", () => store.prune(SCOPE, { at: Number.POSITIVE_INFINITY })],
      ];
      for (const [what, call] of refused) {
        ctx.equal(await refusal(call), "InvariantError", what);
      }
      const head = await store.head(SCOPE);
      ctx.equal([head.seq, head.floor, head.size], [2, 0, 2], "nothing pruned");
    },
  },
  {
    name: "prune reports what it removed and raises the floor",
    async run(factory, ctx) {
      const { store, clock } = await freshStore(factory);
      await store.write(SCOPE, [{ op: "append", body: note("a") }]);
      clock.set(5_000);
      await store.write(SCOPE, [
        { op: "append", body: note("b") },
        { op: "append", body: note("c") },
      ]);
      ctx.equal(
        await store.prune(SCOPE, { seq: 1 }),
        { removed: 0, floor: 0 },
        "nothing below seq 1",
      );
      ctx.equal(await store.prune(SCOPE, { at: 5_000 }), { removed: 1, floor: 1 }, "by time");
      ctx.equal(await store.prune(SCOPE, { seq: 3 }), { removed: 1, floor: 2 }, "by seq");
      ctx.equal((await store.head(SCOPE)).floor, 2, "head");
    },
  },
  {
    name: "a key prune removed keeps rising in rev at its pos; a remove of it lands a tombstone",
    async run(factory, ctx) {
      const { store } = await freshStore(factory);
      await store.write(SCOPE, [{ op: "upsert", key: "k", body: note("a") }]);
      await store.write(SCOPE, [{ op: "upsert", key: "k", body: note("b") }]);
      await store.write(SCOPE, [{ op: "append", body: note("x") }]);
      await store.prune(SCOPE, { seq: 3 });
      const again = landed(await store.write(SCOPE, [{ op: "upsert", key: "k", body: note("b") }]));
      const change = again.changes[0];
      ctx.equal(
        [again.seqs, change?.kind === "entry" ? [change.entry.rev, change.entry.pos] : []],
        [[4], [3, 1]],
        "an upsert of the pruned value lands with the next rev at the first pos",
      );
      await store.prune(SCOPE, { seq: 5 });
      const removed = landed(await store.write(SCOPE, [{ op: "remove", key: "k" }]));
      const tomb = removed.changes[0];
      ctx.equal(
        [
          removed.seqs,
          tomb?.kind === "entry"
            ? [isTombstone(tomb.entry.body), tomb.entry.rev, tomb.entry.pos]
            : [],
        ],
        [[5], [true, 4, 1]],
        "a remove of a pruned live key lands a tombstone",
      );
      await store.prune(SCOPE, { seq: 6 });
      const absent = landed(await store.write(SCOPE, [{ op: "remove", key: "k" }]));
      ctx.equal(absent.seqs, [null], "a remove of a pruned tombstone is a no-op");
      const back = landed(await store.write(SCOPE, [{ op: "upsert", key: "k", body: note("c") }]));
      const last = back.changes[0];
      ctx.equal(
        last?.kind === "entry" ? [last.entry.seq, last.entry.rev, last.entry.pos] : [],
        [6, 5, 1],
        "the key comes back with the next rev at its first pos",
      );
    },
  },
  {
    name: "resetScope starts a new epoch at seq 0",
    async run(factory, ctx) {
      const { store } = await freshStore(factory);
      await store.write(SCOPE, [{ op: "append", body: note("a") }]);
      const before = await store.head(SCOPE);
      const after = await store.resetScope(SCOPE);
      ctx.equal(
        [after.seq, after.size, after.floor, after.epoch !== before.epoch],
        [0, 0, 0, true],
        "head",
      );
      ctx.equal(
        landed(await store.write(SCOPE, [{ op: "append", body: note("b") }])).seqs,
        [1],
        "seqs restart",
      );
    },
  },
  {
    name: "resetScope forgets the producers",
    async run(factory, ctx) {
      const { store } = await freshStore(factory);
      const w = [{ op: "append" as const, body: note("a") }];
      const producer = { producer: { id: "p", batch: 5 } };
      ctx.equal((await store.write(SCOPE, w, producer)).status, "landed", "before the reset");
      await store.resetScope(SCOPE);
      ctx.equal(
        landed(await store.write(SCOPE, w, producer)).seqs,
        [1],
        "the same batch lands again after the reset",
      );
      await store.resetScope(SCOPE);
      const planned: string[] = [];
      const viaPlan = await store.writeWith(
        SCOPE,
        async () => {
          planned.push("called");
          return w;
        },
        producer,
      );
      ctx.equal(
        [viaPlan.status, planned],
        ["landed", ["called"]],
        "writeWith runs the plan for it too",
      );
    },
  },
];

const adapt = (c: ContractCase<LogReaderFactory>): ContractCase<LogStoreFactory> => ({
  name: c.name,
  run: (factory: LogStoreFactory, ctx: CaseContext) => c.run(asReaderFactory(factory), ctx),
});

export const logReaderContract: Contract<LogReaderFactory> = defineContract<LogReaderFactory>(
  "event-log reader",
  readerCases,
);

export const logStoreContract: Contract<LogStoreFactory> = defineContract<LogStoreFactory>(
  "event-log store",
  [...readerCases.map(adapt), ...writerCases],
);
