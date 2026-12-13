import { fakeClock } from "@keel-kit/base/testing/clock";
import { describe, expect, it } from "vitest";
import { createEventLog } from "../src/hub.ts";
import { composeVersionOf } from "../src/registry.ts";
import { createSink, type SinkOp } from "../src/sink.ts";
import { memoryLogStore } from "../src/testing/log-store.ts";
import { contractEventTypes } from "../src/testing.ts";
import type { TypedBody } from "../src/types.ts";

interface Note extends TypedBody {
  type: "test.note";
  text: string;
}
const note = (text: string): Note => ({ type: "test.note", text });

function setUp() {
  const clock = fakeClock();
  const store = memoryLogStore<TypedBody>({
    clock,
    versionOf: composeVersionOf(contractEventTypes),
  });
  return createEventLog<TypedBody>({
    reader: store,
    writer: store,
    clock,
    maxQueued: 10,
    readPage: { limit: 100, maxBytes: 1e6 },
  });
}

describe("createSink", () => {
  it("routes bodies to writes and ephemerals, keeping a leading publish first", async () => {
    const log = setUp();
    const seen: string[] = [];
    const ended = Promise.withResolvers<void>();
    const sub = log.subscribe("s", {
      frame: (f) => {
        for (const c of f.changes)
          if (c.kind === "entry") seen.push(`write ${Reflect.get(c.entry.body, "text")}`);
      },
      ephemeral: (b) => {
        const text = String(Reflect.get(b, "text"));
        seen.push(`publish ${text}`);
        if (text === "end") ended.resolve();
      },
    });
    await sub.ready;
    const route = (b: Note): readonly SinkOp<Note>[] =>
      b.text.startsWith("eph")
        ? [{ op: "publish", body: b }]
        : [{ op: "upsert", key: b.text, body: b }];
    const sink = createSink<Note>(log, "s", { route });
    const outcome = await sink.write([note("eph-before"), note("a"), note("eph-after")]);
    expect(outcome.status === "landed" ? outcome.seqs : []).toEqual([1]);
    log.publish("s", note("end"));
    await ended.promise;
    expect(seen).toEqual(["publish eph-before", "write a", "publish eph-after", "publish end"]);
    sub();
  });

  it("returns a landed outcome at the head when nothing is written", async () => {
    const log = setUp();
    const sink = createSink<Note>(log, "s", { route: (b) => [{ op: "publish", body: b }] });
    const outcome = await sink.write([note("eph")]);
    expect(outcome).toMatchObject({ status: "landed", from: 0, seqs: [], changes: [] });
  });

  it("applies ready-made ops, a remove included, with the publish order of write", async () => {
    const log = setUp();
    const seen: string[] = [];
    const ended = Promise.withResolvers<void>();
    const sub = log.subscribe("s", {
      frame: (f) => {
        for (const c of f.changes) if (c.kind === "entry") seen.push(`write ${c.entry.key ?? ""}`);
      },
      ephemeral: (b) => {
        const text = String(Reflect.get(b, "text"));
        seen.push(`publish ${text}`);
        if (text === "end") ended.resolve();
      },
    });
    await sub.ready;
    const sink = createSink<Note>(log, "s");
    await sink.apply([{ op: "upsert", key: "k", body: note("a") }]);
    const outcome = await sink.apply([
      { op: "publish", body: note("before") },
      { op: "remove", key: "k" },
      { op: "publish", body: note("after") },
    ]);
    expect(outcome.status === "landed" ? outcome.seqs : []).toEqual([2]);
    log.publish("s", note("end"));
    await ended.promise;
    expect(seen).toEqual(["write k", "publish before", "write k", "publish after", "publish end"]);
    sub();
  });

  it("runs the other sinks' hooks before apply", async () => {
    const log = setUp();
    const other = createSink<Note>(log, "s");
    const sink = createSink<Note>(log, "s");
    other.beforeWrite(async () => {
      await other.write([note("flushed")]);
    });
    await sink.apply([{ op: "append", body: note("applied") }]);
    const page = await log.read("s", 0, { limit: 100, maxBytes: 1e6 });
    expect(page.entries.map((e) => Reflect.get(e.body, "text"))).toEqual(["flushed", "applied"]);
  });

  it("publishes a retried batch of publishes only once when a producer numbers it", async () => {
    const log = setUp();
    const seen: string[] = [];
    const ended = Promise.withResolvers<void>();
    const sub = log.subscribe("s", {
      frame: () => {},
      ephemeral: (b) => {
        const text = String(Reflect.get(b, "text"));
        seen.push(text);
        if (text === "end") ended.resolve();
      },
    });
    await sub.ready;
    const sink = createSink<Note>(log, "s");
    const batch: SinkOp<Note>[] = [{ op: "publish", body: note("eph") }];
    const producer = { producer: { id: "p", batch: 1 } };
    const first = await sink.apply(batch, producer);
    const retry = await sink.apply(batch, producer);
    expect([first.status, retry.status]).toEqual(["landed", "duplicate"]);
    expect(first.status === "landed" ? [first.from, first.seqs] : []).toEqual([0, []]);
    log.publish("s", note("end"));
    await ended.promise;
    expect(seen).toEqual(["eph", "end"]);
    sub();
  });

  it("does not re-enter hooks that write through their own sinks", async () => {
    const log = setUp();
    const a = createSink<Note>(log, "s");
    const b = createSink<Note>(log, "s");
    let aRuns = 0;
    let bRuns = 0;
    a.beforeWrite(async () => {
      aRuns += 1;
      await a.write([note("a-hook")]);
    });
    b.beforeWrite(async () => {
      bRuns += 1;
      await b.write([note("b-hook")]);
    });
    await b.write([note("b")]);
    const page = await log.read("s", 0, { limit: 100, maxBytes: 1e6 });
    expect([aRuns, bRuns]).toEqual([1, 1]);
    expect(page.entries.map((e) => Reflect.get(e.body, "text"))).toEqual(["b-hook", "a-hook", "b"]);
  });

  it("drops a cancelled hook", async () => {
    const log = setUp();
    const a = createSink<Note>(log, "s");
    const b = createSink<Note>(log, "s");
    let runs = 0;
    const cancel = a.beforeWrite(async () => {
      runs += 1;
    });
    await b.write([note("one")]);
    cancel();
    await b.write([note("two")]);
    expect(runs).toBe(1);
  });
});
