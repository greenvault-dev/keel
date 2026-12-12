import { describe, expect, it } from "vitest";
import { changesToRows } from "../src/feed.ts";
import type { Change } from "../src/types.ts";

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
      { seq: 3, at: 10, v: 2, body: { type: "t", text: "ab" } },
      { seq: 4, at: 11, v: 2, body: { type: "t", text: "cd" } },
    ]);
  });
});
