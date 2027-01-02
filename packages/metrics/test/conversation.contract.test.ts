import { expect, it } from "vitest";
import {
  type Conversation,
  openAfter,
  rateOf,
  reviewable,
  type Span,
  silences,
  speechFromStates,
  spoke,
  stepOutcomes,
  waits,
} from "../src/conversation.ts";

const span = (from: number, to: number): Span => ({ from, to });
const talk = (
  a: readonly Span[],
  b: readonly Span[],
  more: Partial<Conversation> = {},
): Conversation => ({
  id: "example",
  seconds: 40,
  speech: {
    source: "log",
    complete: true,
    tracks: [
      { speaker: "assistant", spans: a },
      { speaker: "caller", spans: b },
    ],
  },
  ...more,
});
const roles = { after: "caller", by: "assistant" };
const reason = (kind: string) => ({ ok: false, error: { kind } });

it("finds silences from the start to the end, with who spoke around them", () => {
  const c = talk([span(4, 8), span(20, 24)], [span(7, 12)]);
  expect(silences(c, { atLeast: 3 })).toEqual({
    ok: true,
    value: [
      { from: 0, to: 4, before: "assistant" },
      { from: 12, to: 20, after: "caller", before: "assistant" },
      { from: 24, to: 40, after: "assistant" },
    ],
  });
  expect(silences(talk([span(0, 5)], []), { atLeast: 3 })).toMatchObject({
    value: [{ from: 5, to: 40, after: "assistant" }],
  });
});

it("stops listening at a handover", () => {
  const marks = [{ kind: "handover", at: 15 }];
  const c = talk([span(0, 8), span(30, 35)], [], { marks });
  const until = ["handover"];
  expect(silences(c, { atLeast: 3, until })).toMatchObject({ value: [{ from: 8, to: 15 }] });
  const later = talk([span(30, 35)], [span(0, 10)], { marks });
  expect(waits(later, { ...roles, until })).toEqual({
    ok: true,
    value: { waits: [], unanswered: { from: 10, to: 15 } },
  });
  const undated = talk([span(0, 8)], [], { marks: [{ kind: "handover" }] });
  expect(silences(undated, { atLeast: 3, until })).toMatchObject(reason("mark_without_time"));
  const unmarked = talk([span(0, 8)], []);
  expect(silences(unmarked, { atLeast: 3, until })).toMatchObject(reason("no_marks"));
});

it("gives the reason instead of a number when speech is missing", () => {
  const speech = { source: "log", complete: false, tracks: [] } as const;
  expect(silences({ id: "x", seconds: 9 }, { atLeast: 1 })).toMatchObject(reason("no_speech"));
  expect(waits({ id: "x", speech }, roles)).toMatchObject(reason("incomplete_speech"));
  const rough = { ...speech, complete: true, source: "transcript" } as const;
  expect(waits({ id: "x", speech: rough }, roles)).toMatchObject(reason("transcript_times"));
  const { seconds: _, ...endless } = talk([span(0, 2)], []);
  expect(silences(endless, { atLeast: 1 })).toMatchObject(reason("no_length"));
});

it("measures replies, with and without a step, across pauses and overlaps", () => {
  const c = talk(
    // A "mhm" inside the caller's turn, a reply after a step, a reply that interrupts, a plain reply.
    [span(6, 6.5), span(12, 14), span(19, 23), span(27, 30)],
    [span(5, 7), span(8, 9), span(16, 20), span(24, 26), span(32, 33)],
    { steps: [{ name: "lookup", at: 9.5, seconds: 2, outcome: "ok" }] },
  );
  expect(waits(c, roles)).toEqual({
    ok: true,
    value: {
      waits: [
        { from: 9, to: 12, seconds: 3, withStep: true },
        { from: 26, to: 27, seconds: 1, withStep: false },
      ],
      unanswered: { from: 33, to: 40 },
    },
  });
  const undated = { ...c, steps: [{ name: "lookup", outcome: "ok" }] } as const;
  const first = waits(undated, roles);
  expect(first.ok && first.value.waits[0]).toEqual({ from: 9, to: 12, seconds: 3 });
});

const among = (c: Conversation) => reviewable(c, { speaker: "caller", atLeast: 20 });
const test = (c: Conversation) => {
  const open = openAfter(c, "goodbye");
  return open.ok ? ({ ok: true, value: (open.value ?? 0) >= 10 } as const) : open;
};

it("finds no wait when the other only spoke into a longer turn", () => {
  expect(waits(talk([span(0, 10), span(12, 14)], [span(2, 4)]), roles)).toEqual({
    ok: true,
    value: { waits: [] },
  });
});

const withStep = (at: number): unknown => {
  const steps = [{ name: "lookup", at, outcome: "ok" }] as const;
  const m = waits(talk([span(3, 4), span(12, 14)], [span(5, 9)], { steps }), roles);
  return m.ok && m.value.waits[0]?.withStep;
};

it("does not know whether a step without a length was still running", () => {
  expect([withStep(1), withStep(8), withStep(10)]).toEqual([false, undefined, true]);
});

it("names the base of a rate and counts what was left out", () => {
  const long = talk([span(0, 2)], [span(3, 4)], { marks: [{ kind: "goodbye", at: 30 }] });
  const silent = talk([span(0, 2)], []);
  expect(
    rateOf([long, silent, { id: "bare" }, { ...long, marks: [] }, { ...long, seconds: 8 }], {
      base: "long enough to judge",
      among,
      test,
    }),
  ).toEqual({ rate: { k: 1, n: 2, base: "long enough to judge" }, leftOut: { no_speech: 1 } });
  expect(spoke(silent, "caller")).toEqual({ ok: true, value: false });
  expect(stepOutcomes({ id: "x" })).toMatchObject(reason("no_steps"));
  const steps = [{ name: "lookup", outcome: "failed" }] as const;
  expect(stepOutcomes({ id: "x", steps })).toMatchObject({ value: { ok: 0, failed: 1 } });
});

it("turns speaking states into spans and never guesses an end", () => {
  const states = [
    { speaker: "caller", at: 5, speaking: true },
    { speaker: "assistant", at: 0, speaking: true },
    { speaker: "assistant", at: 3, speaking: false },
    { speaker: "assistant", at: 9, speaking: true },
    { speaker: "assistant", at: 10, speaking: true },
  ];
  const speakers = ["assistant", "caller", "guest"];
  expect(speechFromStates(states, { speakers, seconds: 12 })).toEqual({
    source: "log",
    complete: true,
    tracks: [
      { speaker: "assistant", spans: [span(0, 3), span(9, 12)] },
      { speaker: "caller", spans: [span(5, 12)] },
      { speaker: "guest", spans: [] },
    ],
  });
  expect(speechFromStates(states, { speakers })).toMatchObject({
    complete: false,
    tracks: [{ spans: [span(0, 3)] }, { spans: [] }, { spans: [] }],
  });
});
