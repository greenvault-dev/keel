import { expect, it } from "vitest";
import {
  AudienceSlideSchema,
  adjustSlidePosition,
  audienceSlide,
  contentAt,
  makePresentation,
  presentationOf,
  proposeEdit,
  ReportSchema,
  reconcile,
  type Slide,
  sameShape,
  slideFieldId,
} from "../src/index.ts";
import { report, seed, step } from "./report.ts";

const source = { documentId: "plan", revisionId: "baseline", title: "Plan" };
const first: Slide = {
  id: "opening",
  title: "Volume",
  body: "Up",
  notes: "Ask for feedback",
  layout: "split",
  compact: false,
  graphic: { kind: "columns", points: [{ label: "Week", value: 4 }] },
};
const last: Slide = {
  ...first,
  id: "end",
  title: "Questions",
  graphic: { kind: "question", points: [] },
};
const deck = (...slides: Slide[]) => makePresentation({ source, slides });

it("round-trips an independent deck without a source or a table", () => {
  const slides = [last, first];
  const initial = makePresentation({ slides });
  const state = step(seed(initial), { kind: "save", revisionId: "second" });
  expect(presentationOf(state.draft)).toEqual({ slides });
  expect(state.revisions.at(-1)?.report).toEqual(initial);
  expect(
    ReportSchema.safeParse({ blocks: [...initial.blocks.slice(0, 3), ...deck(first).blocks] })
      .success,
  ).toBe(false);
});

it("preserves the source and notes through a proposed move, layout change, undo and restore", () => {
  const initial = deck(first, last);
  const position = adjustSlidePosition({ x: 25, y: 30, w: 40, h: 30 }, 100, -100, 1.5);
  expect(position).toEqual({ x: 39, y: 13, w: 60, h: 45 });
  const moved: Slide = { ...first, layout: "flip", position };
  let state = seed(initial);
  const change = proposeEdit(state, "move", "Move the opening", deck(last, moved));
  state = step(state, { kind: "propose", change });
  const revised = { ...first, notes: "Allow five minutes" };
  state = step(state, { kind: "edit", report: deck(revised, last) });
  state = step(state, { kind: "accept", groupId: "move-edit" });
  expect(contentAt(state.draft, slideFieldId(first.id, "notes"))?.text).toBe(revised.notes);
  const saved = { source, slides: [last, { ...moved, notes: revised.notes }] };
  expect(presentationOf(state.draft)).toEqual(saved);
  state = step(state, { kind: "save", revisionId: "two" });
  state = step(state, { kind: "undo", groupId: "move-edit" });
  expect(state.draft).toEqual(deck(revised, last));
  state = step(state, { kind: "save", revisionId: "three" });
  state = step(state, { kind: "restore", revisionId: "two" });
  expect(presentationOf(state.draft)).toEqual(saved);
});

it("keeps conflicting structural changes visible and rejects incomplete or ambiguous slides", () => {
  const middle = { ...first, id: "middle" };
  const initial = deck(first, middle, last);
  const moved = deck(first, last, middle);
  expect(reconcile(initial, moved, deck(middle, first, last))).toEqual({
    report: moved,
    overlap: true,
  });
  expect(sameShape(initial, deck({ ...first, compact: true }, middle, last))).toBe(false);
  expect(
    sameShape(
      initial,
      makePresentation({ source: { ...source, revisionId: "new" }, slides: [first, middle, last] }),
    ),
  ).toBe(false);
  expect(presentationOf(report("Volume"))).toBeUndefined();
  expect(ReportSchema.safeParse({ blocks: initial.blocks.slice(0, -1) }).success).toBe(false);
  expect(() => deck(first, first)).toThrow();
  expect(() => deck({ ...first, position: { x: 60, y: 20, w: 41, h: 25 } })).toThrow();
});

it("limits audience data to visible fields, including nested graphic values", () => {
  const slide = {
    ...first,
    source,
    graphic: { ...first.graphic, points: [{ label: "Week", value: 4, notes: "Private" }] },
  };
  const visible = AudienceSlideSchema.parse(audienceSlide(slide));
  const { notes: _, ...expected } = first;
  expect(visible).toEqual(expected);
  expect(AudienceSlideSchema.safeParse(first).success).toBe(false);
});
