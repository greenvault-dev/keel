import { describe, expect, it } from "vitest";
import {
  createReader,
  type ReaderInput,
  type ReaderState,
  readerCursor,
  step,
} from "../src/reader.ts";
import { tombstone } from "../src/registry.ts";
import type { Change, Entry, TypedBody } from "../src/types.ts";

interface Note extends TypedBody {
  text: string;
}
const note = (text: string): Note => ({ type: "test.note", text });

function entry(seq: number, text: string, extra: Partial<Entry<Note>> = {}): Change<Note> {
  return {
    kind: "entry",
    entry: { seq, pos: extra.pos ?? seq, at: 0, v: 1, body: note(text), ...extra },
  };
}
function delta(seq: number, key: string, rev: number, text: string): Change<Note> {
  return { kind: "delta", key, seq, at: 0, v: 1, rev, field: "text", body: note(text) };
}
const live = (
  from: number,
  head: number,
  changes: Change<Note>[],
  epoch = "e",
): ReaderInput<Note> => ({
  t: "live",
  epoch,
  from,
  head,
  changes,
});

/** Feeds inputs in order; returns the last state and everything delivered and asked for. */
function run(start: ReaderState, inputs: ReaderInput<Note>[]) {
  let state = start;
  const delivered: Change<Note>[] = [];
  const asked: string[] = [];
  for (const input of inputs) {
    const out = step(state, input);
    state = out.state;
    delivered.push(...out.deliver);
    if (out.resubscribe) asked.push("resubscribe");
    if (out.resetConsumer) asked.push("resetConsumer");
  }
  return { state, delivered, asked };
}

const seqs = (c: readonly Change<Note>[]): number[] =>
  c.map((x) => (x.kind === "entry" ? x.entry.seq : x.seq));
const texts = (c: readonly Change<Note>[]): string[] =>
  c.map((x) => (x.kind === "entry" ? x.entry.body.text : x.body.text));

/** A live reader at seq 2 holding key k extended to "ab" at rev 2. */
function liveWithText(): ReaderState {
  return run(createReader(null), [
    {
      t: "replay",
      epoch: "e",
      changes: [entry(2, "ab", { key: "k", rev: 2, pos: 1, field: "text" })],
    },
    { t: "caughtUp", cursor: { epoch: "e", seq: 2 } },
  ]).state;
}

describe("step", () => {
  it("delivers a replay without gap checks; the cursor becomes caughtUp's head", () => {
    const r = run(createReader(null), [
      { t: "subscribing" },
      { t: "replay", epoch: "e", changes: [entry(3, "a"), entry(7, "b")] },
    ]);
    expect(seqs(r.delivered)).toEqual([3, 7]);
    expect([r.state.seq, r.state.phase]).toEqual([0, "replaying"]);
    const caught = step(r.state, { t: "caughtUp", cursor: { epoch: "e", seq: 9 } });
    expect([caught.state.seq, caught.state.phase, readerCursor(caught.state)]).toEqual([
      9,
      "live",
      { epoch: "e", seq: 9 },
    ]);
  });

  it("discards a frame past the cursor while replaying, without resubscribing", () => {
    const r = run(createReader({ epoch: "e", seq: 5 }), [live(6, 8, [entry(7, "x")])]);
    expect([r.delivered, r.asked, r.state.seq]).toEqual([[], [], 5]);
  });

  it("asks to resubscribe once when a live frame starts past the cursor", () => {
    const r = run(liveWithText(), [live(4, 5, [entry(5, "x")]), live(5, 6, [entry(6, "y")])]);
    expect([r.delivered, r.asked, r.state.phase, r.state.seq]).toEqual([
      [],
      ["resubscribe"],
      "replaying",
      2,
    ]);
  });

  it("drops a frame from another epoch", () => {
    const r = run(liveWithText(), [live(2, 3, [entry(3, "x")], "other")]);
    expect([r.delivered, r.asked, r.state.seq]).toEqual([[], [], 2]);
  });

  it("applies a contiguous frame and skips what an overlapping one already covered", () => {
    const r = run(liveWithText(), [
      live(2, 4, [entry(3, "a"), entry(4, "b")]),
      live(3, 5, [entry(4, "b"), entry(5, "c")]),
    ]);
    expect([seqs(r.delivered), r.state.seq]).toEqual([[3, 4, 5], 5]);
  });

  it("drops a delta at or below the held rev", () => {
    const r = run(liveWithText(), [live(2, 3, [delta(3, "k", 2, "zz")])]);
    expect([r.delivered, r.asked, r.state.seq]).toEqual([[], [], 3]);
  });

  it("treats a delta past the next rev as a gap and delivers nothing of its frame", () => {
    const r = run(liveWithText(), [live(2, 4, [entry(3, "a"), delta(4, "k", 4, "zz")])]);
    expect([r.delivered, r.asked, r.state.phase, r.state.seq]).toEqual([
      [],
      ["resubscribe"],
      "replaying",
      2,
    ]);
  });

  it("delivers the next delta and remembers the text", () => {
    const r = run(liveWithText(), [live(2, 3, [delta(3, "k", 3, "cd")])]);
    expect(texts(r.delivered)).toEqual(["cd"]);
    expect(r.state.keys.get("k")).toEqual({ rev: 3, field: "text", text: "abcd" });
  });

  it("turns a full extend value after delivered text into its unseen suffix", () => {
    const r = run(liveWithText(), [
      { t: "subscribing" },
      {
        t: "replay",
        epoch: "e",
        changes: [entry(6, "abcdef", { key: "k", rev: 5, pos: 1, field: "text" })],
      },
    ]);
    expect(r.delivered).toEqual([delta(6, "k", 5, "cdef")]);
  });

  it("delivers nothing for a full value that adds no text", () => {
    const r = run(liveWithText(), [
      { t: "subscribing" },
      {
        t: "replay",
        epoch: "e",
        changes: [entry(6, "ab", { key: "k", rev: 3, pos: 1, field: "text" })],
      },
    ]);
    expect([r.delivered, r.state.keys.get("k")?.rev]).toEqual([[], 3]);
  });

  it("asks the consumer to start over when a full value does not extend the text", () => {
    const r = run(liveWithText(), [
      { t: "subscribing" },
      {
        t: "replay",
        epoch: "e",
        changes: [entry(6, "xy", { key: "k", rev: 5, pos: 1, field: "text" })],
      },
    ]);
    expect([r.delivered, r.asked, readerCursor(r.state)]).toEqual([
      [],
      ["resubscribe", "resetConsumer"],
      null,
    ]);
  });

  it("clears a key on its tombstone", () => {
    const removed: Change<Note> = {
      kind: "entry",
      entry: {
        seq: 3,
        pos: 1,
        at: 0,
        v: 1,
        body: { ...note(""), ...tombstone("k") },
        key: "k",
        rev: 3,
      },
    };
    const r = run(liveWithText(), [live(2, 3, [removed])]);
    expect([seqs(r.delivered), r.state.keys.has("k")]).toEqual([[3], false]);
    const after = step(r.state, live(3, 4, [delta(4, "k", 4, "zz")]));
    expect(after.resubscribe).toBe(true);
  });

  it("drops a keyed entry at or below the held rev", () => {
    const r = run(liveWithText(), [live(2, 3, [entry(3, "old", { key: "k", rev: 2, pos: 1 })])]);
    expect(r.delivered).toEqual([]);
  });

  it("never delivers again what a frame delivered during a replay", () => {
    const r = run(createReader({ epoch: "e", seq: 1 }), [
      live(1, 3, [entry(2, "a"), entry(3, "b")]),
      { t: "replay", epoch: "e", changes: [entry(2, "a"), entry(3, "b"), entry(4, "c")] },
      { t: "caughtUp", cursor: { epoch: "e", seq: 4 } },
    ]);
    expect([seqs(r.delivered), r.state.seq, r.state.phase]).toEqual([[2, 3, 4], 4, "live"]);
  });

  it("keeps a delta it cannot place during a replay, so the replay's entry for it is delivered", () => {
    const r = run(createReader({ epoch: "e", seq: 5 }), [
      { t: "subscribing" },
      live(5, 6, [delta(6, "k", 3, "lo")]),
      { t: "replay", epoch: "e", changes: [entry(6, "Hello", { key: "k", rev: 3, pos: 1 })] },
      { t: "caughtUp", cursor: { epoch: "e", seq: 6 } },
    ]);
    expect([seqs(r.delivered), texts(r.delivered), r.state.seq]).toEqual([[6], ["Hello"], 6]);
    expect(r.state.keys.get("k")?.rev).toBe(3);
  });

  it("applies a live frame during a replay only up to a delta it cannot place", () => {
    const r = run(createReader({ epoch: "e", seq: 5 }), [
      live(5, 8, [entry(6, "a"), delta(7, "k", 3, "lo"), entry(8, "b")]),
    ]);
    expect([seqs(r.delivered), r.state.seq, r.state.delivered]).toEqual([[6], 5, 6]);
    const after = run(r.state, [
      {
        t: "replay",
        epoch: "e",
        changes: [entry(6, "a"), entry(7, "Hello", { key: "k", rev: 3, pos: 1 }), entry(8, "b")],
      },
      { t: "caughtUp", cursor: { epoch: "e", seq: 8 } },
    ]);
    expect([seqs(after.delivered), after.state.seq]).toEqual([[7, 8], 8]);
  });

  it("delivers a keyed entry with the next rev after an extended value", () => {
    const r = run(liveWithText(), [live(2, 3, [entry(3, "new", { key: "k", rev: 3, pos: 1 })])]);
    expect([texts(r.delivered), r.state.keys.get("k")]).toEqual([["new"], { rev: 3 }]);
  });

  it("clears everything on a server reset and starts a full replay at 0", () => {
    const r = run(liveWithText(), [{ t: "reset", cursor: { epoch: "f", seq: 9 }, replay: "full" }]);
    expect([r.asked, r.state.epoch, r.state.seq, r.state.keys.size, r.state.phase]).toEqual([
      ["resetConsumer"],
      "f",
      0,
      0,
      "replaying",
    ]);
  });

  it("keeps the reset cursor when no replay follows", () => {
    const r = run(liveWithText(), [{ t: "reset", cursor: { epoch: "f", seq: 9 }, replay: "none" }]);
    expect([r.state.seq, r.state.delivered]).toEqual([9, 9]);
  });

  it("starts over on a caughtUp from another epoch", () => {
    const r = run(liveWithText(), [{ t: "caughtUp", cursor: { epoch: "g", seq: 1 } }]);
    expect([r.asked, readerCursor(r.state)]).toEqual([["resubscribe", "resetConsumer"], null]);
  });
});
