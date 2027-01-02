import { expect, it } from "vitest";
import type { Conversation } from "../src/conversation.ts";
import { ConversationSchema, RateSchema } from "../src/schema.ts";

const conversation: Conversation = {
  id: "example-1",
  startedAt: "2026-03-02T09:30:00+01:00",
  seconds: 40,
  speech: {
    source: "log",
    complete: true,
    tracks: [
      { speaker: "assistant", spans: [{ from: 0, to: 4.5 }] },
      { speaker: "caller", spans: [] },
    ],
  },
  steps: [{ name: "lookup", outcome: "refused" }],
  marks: [],
  ending: { kind: "hung-up" },
};
const withSpan = (from: number, to: number) => ({
  id: "example-2",
  speech: { source: "log", complete: false, tracks: [{ speaker: "a", spans: [{ from, to }] }] },
});

it("keeps what is known, an empty list and an absent field apart", () => {
  expect(ConversationSchema.parse(conversation)).toEqual(conversation);
  expect(ConversationSchema.parse({ id: "bare" })).toEqual({ id: "bare" });
});

it("refuses spoken words, guessed spans, doubled speakers and times without a zone", () => {
  const speech = { source: "log", complete: true, tracks: [{ speaker: "a", spans: [] }] };
  for (const wrong of [
    { ...conversation, transcript: "hello" },
    withSpan(3, 3),
    withSpan(-1, 2),
    { id: "x", speech: { ...speech, tracks: [...speech.tracks, ...speech.tracks] } },
    { id: "x", startedAt: "2026-03-02T09:30:00" },
    { id: "x", steps: [{ name: "lookup", outcome: "success" }] },
    { id: "x", seconds: undefined },
    { id: " " },
    { ...withSpan(6100, 11_900), seconds: 47.5 },
  ])
    expect(ConversationSchema.safeParse(wrong).success, JSON.stringify(wrong)).toBe(false);
});

it("accepts an empty base and refuses a count that cannot be", () => {
  expect(RateSchema.parse({ k: 0, n: 0, base: "all" })).toEqual({ k: 0, n: 0, base: "all" });
  for (const wrong of [{ k: 2, n: 1 }, { k: 0.5, n: 1 }, { k: -1, n: 1 }, { k: 1 }])
    expect(RateSchema.safeParse(wrong).success).toBe(false);
});
