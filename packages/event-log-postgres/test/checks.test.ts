// What the store and writeInTx refuse before any SQL runs: text Postgres cannot store, names too long
// for its indexes, and numbers it cannot bind. Each refusal is an InvariantError, never a database error.
import { fakeClock } from "@keel-kit/base/testing/clock";
import { composeVersionOf, type StoreConfig, type TypedBody } from "@keel-kit/event-log";
import { contractEventTypes } from "@keel-kit/event-log/testing";
import type { Queryable } from "@keel-kit/pg-kit";
import { isInvariantError } from "@keel-kit/result";
import { describe, expect, it } from "vitest";
import { pgLogStore, pruneAll, readHead, writeInTx } from "../src/index.ts";
import { MAX_NAME_BYTES } from "../src/names.ts";
import { NAMES } from "./support.ts";

const cfg: StoreConfig<TypedBody> = {
  clock: fakeClock({ now: 1_000 }),
  versionOf: composeVersionOf(contractEventTypes),
};
const note = (text: string): TypedBody & { text: string } => ({ type: "test.note", text });

/** A Queryable that records each statement and answers none: any SQL reached fails the case. */
function silent(): { q: Queryable; statements: string[] } {
  const statements: string[] = [];
  const q: Queryable = {
    query: async (text) => {
      statements.push(text);
      throw new Error("no statement was expected");
    },
  };
  return { q, statements };
}

async function refusal(run: (q: Queryable) => Promise<unknown>): Promise<[boolean, string[]]> {
  const { q, statements } = silent();
  try {
    await run(q);
  } catch (e) {
    return [isInvariantError(e), statements];
  }
  return [false, statements];
}

const store = (q: Queryable) =>
  pgLogStore({ ...cfg, names: NAMES, runInScope: (_scope, _mode, fn) => fn(q) });
const long = "k".repeat(MAX_NAME_BYTES + 1);

describe("writes Postgres cannot store", () => {
  it.each([
    ["U+0000 in a body", "s", [{ op: "append", body: note("a\u0000b") }], undefined],
    ["a lone surrogate in a body", "s", [{ op: "append", body: note("a\ud800") }], undefined],
    [
      "a lone surrogate in extend text",
      "s",
      [{ op: "extend", key: "k", field: "text", body: note("\udc00") }],
      undefined,
    ],
    [
      "U+0000 in an extend field",
      "s",
      [{ op: "extend", key: "k", field: "te\u0000xt", body: note("x") }],
      undefined,
    ],
    ["U+0000 in a key", "s", [{ op: "upsert", key: "k\u0000", body: note("x") }], undefined],
    ["a key over the byte limit", "s", [{ op: "remove", key: long }], undefined],
    ["U+0000 in a scope", "a\u0000b", [{ op: "append", body: note("x") }], undefined],
    ["a scope over the byte limit", long, [{ op: "append", body: note("x") }], undefined],
    ["an empty producer id", "s", [], { producer: { id: "", batch: 1 } }],
    ["a producer id over the byte limit", "s", [], { producer: { id: long, batch: 1 } }],
    ["a fractional producer batch", "s", [], { producer: { id: "p", batch: 1.5 } }],
  ] as const)("refuses %s", async (_label, scope, writes, o) => {
    expect(await refusal((q) => writeInTx(q, NAMES, cfg, scope, writes, o))).toEqual([true, []]);
    expect(await refusal((q) => store(q).write(scope, writes, o))).toEqual([true, []]);
  });

  it("refuses a key from writeWith's plan before landing anything", async () => {
    const statements: string[] = [];
    const q: Queryable = {
      query: async (text: string) => {
        statements.push(text);
        // The head lock finds a live head; nothing else runs before the plan's batch is checked.
        const head = { epoch: "abc", seq: 0, floor: 0, size: 0, gone: false };
        return {
          rows: JSON.parse(JSON.stringify(text.includes("for update") ? [head] : [])),
          rowCount: 1,
        };
      },
    };
    const outcome = store(q).writeWith("s", async () => [
      { op: "upsert", key: "k\u0000", body: note("x") },
    ]);
    await expect(outcome).rejects.toSatisfy(isInvariantError);
    expect(statements).toHaveLength(1);
  });
});

describe("numbers Postgres cannot bind", () => {
  it.each([
    [
      "a fractional read bound",
      (q: Queryable) => store(q).read("s", 0.5, { limit: 1, maxBytes: 1 }),
    ],
    [
      "a NaN read bound",
      (q: Queryable) => store(q).read("s", Number.NaN, { limit: 1, maxBytes: 1 }),
    ],
    [
      "a fractional window bound",
      (q: Queryable) => store(q).window("s", { beforePos: 2.5, limit: 1, maxBytes: 1 }),
    ],
    ["a fractional prune seq", (q: Queryable) => store(q).prune("s", { seq: 1.5 })],
    [
      "an infinite prune time",
      (q: Queryable) => store(q).prune("s", { at: Number.POSITIVE_INFINITY }),
    ],
    [
      "an infinite pruneAll age",
      (q: Queryable) => pruneAll(q, NAMES, { olderThanMs: Number.POSITIVE_INFINITY, batch: 1 }),
    ],
    [
      "a negative pruneAll age",
      (q: Queryable) => pruneAll(q, NAMES, { olderThanMs: -1, batch: 1 }),
    ],
    ["a scope holding U+0000 in readHead", (q: Queryable) => readHead(q, NAMES, "\u0000")],
  ])("refuses %s", async (_label, run) => {
    expect(await refusal(run)).toEqual([true, []]);
  });
});
