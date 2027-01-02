import type { Conversation } from "@keel-kit/metrics/conversation";
import { expect, it } from "vitest";
import {
  conversationOverview,
  conversationStrip,
  type FigureDrawing,
  type FigurePaint,
  figureSvg,
  type StripLabels,
  voiceStrip,
} from "../src/index.ts";

const paint: FigurePaint = {
  ground: "#ffffff",
  text: "#111111",
  muted: "#555555",
  line: "#cccccc",
  quiet: "#eeeeee",
  series: ["#aa0000", "#00aa00", "#0000aa"],
  tone: { success: "#117711", warning: "#997700", danger: "#991111" },
  font: "sans-serif",
  radius: 4,
};
const labels: StripLabels = {
  speakers: { assistant: "Assistant" },
  steps: "Steps",
  seconds: (s) => `${s} s`,
  marks: { goodbye: { text: "Goodbye" } },
  outcomes: { refused: "nothing found", failed: "failed", unknown: "not known" },
  silence: "silence",
  undated: "no time",
  unmeasured: (reason) => `hidden: ${reason}`,
};
const example: Conversation = {
  id: "example",
  seconds: 60,
  speech: {
    source: "log",
    complete: true,
    tracks: [
      {
        speaker: "assistant",
        spans: [
          { from: 0, to: 20 },
          { from: 23, to: 30 },
        ],
      },
      { speaker: "caller", spans: [{ from: 21, to: 22 }] },
    ],
  },
  steps: [
    { name: "first", at: 40, seconds: 1, outcome: "ok" },
    { name: "second", at: 41, outcome: "failed" },
    { name: "third", outcome: "unknown" },
  ],
  marks: [{ kind: "goodbye", at: 28 }, { kind: "handover" }],
};
const words = (d: FigureDrawing): string => d.nodes.map((n) => n.text ?? "").join("\n");
const inside = (d: FigureDrawing): boolean =>
  d.hits.every((h) => h.x >= 0 && h.width >= 0 && h.x + h.width <= d.width + 0.01);

it.each([240, 360, 604, 900])("shows every label somewhere at %i px", (width) => {
  const strip = conversationStrip(example, {
    paint,
    width,
    label: "Example",
    labels,
    silence: { atLeast: 1 },
  });
  for (const label of [
    "Assistant",
    "caller",
    "Goodbye",
    "first",
    "second: failed",
    "third: not known (no time)",
    "handover (no time)",
    "30 s",
    "1 s",
  ])
    expect(words(strip)).toContain(label);
  expect(inside(strip)).toBe(true);
  expect(new Set(strip.hits.map((h) => h.id)).size).toBe(strip.hits.length);
});

it("says why silences are missing, and lists a conversation without times", () => {
  const speech = { source: "log", complete: false, tracks: [] } as const;
  const o = { paint, width: 400, label: "Example", labels, silence: { atLeast: 1 } };
  expect(words(conversationStrip({ id: "x", seconds: 9, speech }, o))).toContain(
    "hidden: incomplete_speech",
  );
  const bare = conversationStrip({ id: "x", steps: [{ name: "only", outcome: "refused" }] }, o);
  expect(words(bare)).toBe("hidden: no_speech\nonly: nothing found (no time)");
});

const at = (zero: number, clock: { from: number; to: number }) =>
  voiceStrip(example, {
    paint,
    width: 612,
    label: "Example",
    labels,
    lead: "assistant",
    zero,
    clock,
  });

it("lines strips up on a shared clock and points back to the conversation's own seconds", () => {
  const strip = at(28, { from: -10, to: 20 });
  const goodbye = strip.hits.find((h) => h.id === "mark-0");
  expect(goodbye).toMatchObject({ conversation: "example", time: { from: 28, to: 28 }, x: 201 });
  expect(strip.hits.filter((h) => h.id.startsWith("speech")).map((h) => h.time?.from)).toEqual([
    21, 0, 23,
  ]);
  // From 18 to 48 s on 600 px, with 6 px free at each edge.
  expect(strip.hits[0]).toMatchObject({
    id: "conversation",
    x: 6,
    width: 600,
    time: { from: 18, to: 48 },
  });
  const late = at(50, { from: -10, to: 20 }).hits[0];
  expect(late).toMatchObject({ x: 6, width: 400, time: { from: 40, to: 60 } });
  expect(figureSvg(strip)).toBe(figureSvg(at(28, { from: -10, to: 20 })));
});

it("draws a mark at the very start and end whole", () => {
  const marks = [
    { kind: "goodbye", at: 0 },
    { kind: "goodbye", at: 60 },
  ];
  const o = { paint, width: 400, label: "Example", labels };
  const edges = { ...example, steps: [], marks };
  for (const strip of [
    conversationStrip(edges, o),
    voiceStrip(edges, { ...o, lead: "assistant" }),
  ]) {
    const diamonds = strip.nodes.flatMap((n) =>
      n.tag === "path" && n.attributes.d.includes("l5 5-5 5-5-5z") ? [n.attributes.d] : [],
    );
    const middles = diamonds.map((d) => Number(d.slice(1).split(" ")[0]));
    expect(middles).toHaveLength(2);
    expect(Math.min(...middles)).toBeGreaterThanOrEqual(5);
    expect(Math.max(...middles)).toBeLessThanOrEqual(395);
  }
});

it("counts the conversations it cannot line up", () => {
  const overview = conversationOverview(
    [{ label: "All", conversations: [example, { id: "bare", seconds: 9 }] }],
    {
      paint,
      width: 400,
      label: "Example",
      lead: "assistant",
      mark: "goodbye",
      aligned: true,
      labels: {
        lead: "Assistant",
        others: "Caller",
        quiet: "Nobody",
        unknown: "not known",
        mark: "Goodbye",
        axis: "time",
        leftOut: (n) => `${n} without a goodbye`,
      },
    },
  );
  expect(overview.hits.map((h) => h.conversation)).toEqual(["example"]);
  expect(words(overview)).toContain("1 without a goodbye");
});

it("never draws a gap as silence when nobody knows whether somebody spoke", () => {
  const draw = (c: Conversation): FigureDrawing =>
    conversationOverview([{ label: "All", conversations: [c] }], {
      paint,
      width: 400,
      label: "Example",
      lead: "assistant",
      until: ["handover"],
      labels: {
        lead: "Assistant",
        others: "Caller",
        quiet: "Nobody",
        unknown: "not known",
        axis: "time",
        leftOut: String,
      },
    });
  const grounds = (c: Conversation): number =>
    draw(c).nodes.filter((n) => n.tag === "path" && n.attributes.fill === paint.line).length;
  const none = { source: "log", complete: true, tracks: [] } as const;
  const silent: Conversation = { id: "a", seconds: 30, speech: none, marks: [] };
  expect([grounds(silent), words(draw(silent)).includes("not known")]).toEqual([1, false]);
  for (const c of [
    { id: "b", seconds: 30 },
    { ...silent, speech: { ...none, complete: false } },
    { ...silent, speech: { ...none, source: "transcript" } },
  ] satisfies Conversation[])
    expect([grounds(c), words(draw(c)).includes("not known")]).toEqual([0, true]);
  const handedOver = draw({ ...silent, marks: [{ kind: "handover", at: 10 }] });
  expect(words(handedOver)).toContain("not known");

  const partial = { ...silent, speech: { ...none, complete: false } };
  const strip = { paint, width: 400, label: "Example", labels };
  expect(words(conversationStrip(partial, strip))).toContain("hidden: incomplete_speech");
  expect(words(voiceStrip(partial, { ...strip, lead: "assistant" }))).toContain(
    "hidden: incomplete_speech",
  );
});
