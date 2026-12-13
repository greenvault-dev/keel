import { describe, expect, it } from "vitest";
import { changesToRows, type LogRow } from "../src/feed.ts";
import { planWrites } from "../src/plan.ts";
import type { Change, Entry, Write } from "../src/types.ts";

describe("changesToRows", () => {
  it("keeps an entry's seq, time, version and body, and a delta's unseen text", () => {
    const changes: Change<{ type: string; text: string }>[] = [
      {
        kind: "entry",
        entry: { seq: 3, pos: 1, at: 10, v: 2, body: { type: "t", text: "ab" }, key: "k", rev: 1 },
      },
      {
        kind: "delta",
        key: "k",
        seq: 4,
        at: 11,
        v: 2,
        rev: 2,
        field: "text",
        body: { type: "t", text: "cd" },
      },
    ];
    expect(changesToRows(changes)).toEqual([
      { seq: 3, at: 10, v: 2, body: { type: "t", text: "ab" }, kind: "entry", key: "k", rev: 1 },
      {
        seq: 4,
        at: 11,
        v: 2,
        body: { type: "t", text: "cd" },
        kind: "delta",
        key: "k",
        rev: 2,
        field: "text",
      },
    ]);
  });

  it("tells the whole value of an extend after an upsert from the deltas that follow it", () => {
    type Body = { type: string; text: string };
    const held = new Map<string, Entry<Body>>();
    let seq = 0;
    const land = (writes: Write<Body>[]): LogRow<Body>[] => {
      const planned = planWrites<Body>({
        writes,
        held: (k) => held.get(k),
        pruned: () => undefined,
        seq,
        at: 1,
        versionOf: () => 1,
      });
      for (const e of planned.entries) if (e.key !== undefined) held.set(e.key, e);
      seq = planned.seq;
      return changesToRows(planned.changes);
    };
    const rows = [
      ...land([{ op: "upsert", key: "k", body: { type: "t", text: "He" } }]),
      ...land([{ op: "extend", key: "k", field: "text", body: { type: "t", text: "llo" } }]),
      ...land([{ op: "extend", key: "k", field: "text", body: { type: "t", text: " world" } }]),
    ];
    expect(rows.map((r) => [r.kind, r.key, r.rev, r.field, r.body.text])).toEqual([
      ["entry", "k", 1, undefined, "He"],
      ["entry", "k", 2, "text", "Hello"],
      ["delta", "k", 3, "text", " world"],
    ]);
    // A consumer that replaces on an entry and appends on a delta holds the stored value.
    let text = "";
    for (const r of rows) text = r.kind === "delta" ? text + r.body.text : r.body.text;
    expect(text).toBe("Hello world");
  });
});
