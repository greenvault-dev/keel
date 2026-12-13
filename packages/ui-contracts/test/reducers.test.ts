import { InvariantError } from "@keel-kit/result/invariant";
import { describe, expect, it } from "vitest";
import {
  anchorRef,
  compareSheetLayers,
  NOTICE_MS,
  NOTICE_NONE,
  type NoticeEffect,
  type NoticeEvent,
  type NoticeState,
  noticeReducer,
  OPEN_ROW_NONE,
  openRowReducer,
  roving,
  SHEET_LAYERS_EMPTY,
  type SheetLayerEvent,
  type SheetLayerState,
  sheetLayerReducer,
  sheetRank,
  sheetScrimOwner,
  topSheet,
} from "../src/index.ts";

function runSheets(events: readonly SheetLayerEvent[]): {
  state: SheetLayerState;
  effects: unknown[];
} {
  let state = SHEET_LAYERS_EMPTY;
  const effects: unknown[] = [];
  for (const e of events) {
    const step = sheetLayerReducer(state, e);
    state = step.state;
    effects.push(...step.effects);
  }
  return { state, effects };
}

const opener = anchorRef("share-button");

describe("sheetLayerReducer", () => {
  it("stacks by rank, then by opening order; a confirm outranks", () => {
    const { state } = runSheets([
      { type: "open", id: "share", kind: "modal" },
      { type: "open", id: "ask", kind: "confirm" },
      { type: "open", id: "later", kind: "modal" },
    ]);
    expect(state.layers.map((l) => l.id)).toEqual(["share", "later", "ask"]);
    expect(topSheet(state)?.id).toBe("ask");
    expect(sheetScrimOwner(state)?.id).toBe("share");
  });

  it("keeps a reopened sheet's place in the opening order", () => {
    const { state } = runSheets([
      { type: "open", id: "a", kind: "modal" },
      { type: "open", id: "b", kind: "modal" },
      { type: "open", id: "a", kind: "modal", dismissible: false },
    ]);
    expect(state.layers.map((l) => [l.id, l.dismissible])).toEqual([
      ["a", false],
      ["b", true],
    ]);
  });

  it.each(["escape", "scrim"] as const)("%s dismisses only the top sheet", (type) => {
    const { state } = runSheets([
      { type: "open", id: "a", kind: "modal" },
      { type: "open", id: "b", kind: "standalone" },
    ]);
    expect(sheetLayerReducer(state, { type }).effects).toEqual([{ type: "dismiss", id: "b" }]);
  });

  it.each(["escape", "scrim"] as const)(
    "%s on a non-dismissible top sheet dismisses nothing, not the one below",
    (type) => {
      const { state } = runSheets([
        { type: "open", id: "a", kind: "modal" },
        { type: "open", id: "ask", kind: "confirm", dismissible: false },
      ]);
      expect(sheetLayerReducer(state, { type }).effects).toEqual([]);
    },
  );

  it("a drag on a sheet that is not on top dismisses nothing", () => {
    const { state } = runSheets([
      { type: "open", id: "a", kind: "modal" },
      { type: "open", id: "b", kind: "modal" },
    ]);
    expect(sheetLayerReducer(state, { type: "request", id: "a" }).effects).toEqual([]);
    expect(sheetLayerReducer(state, { type: "request", id: "b" }).effects).toEqual([
      { type: "dismiss", id: "b" },
    ]);
  });

  it("returns focus to the opener when the top sheet closes", () => {
    const { effects, state } = runSheets([
      { type: "open", id: "share", kind: "modal", source: opener },
      { type: "close", id: "share" },
    ]);
    expect(effects).toEqual([{ type: "focus-source", anchor: opener }]);
    expect(state.layers).toEqual([]);
  });

  it("moves focus to the sheet below when a top sheet without an opener closes", () => {
    const { effects } = runSheets([
      { type: "open", id: "a", kind: "modal" },
      { type: "open", id: "b", kind: "modal" },
      { type: "close", id: "b" },
    ]);
    expect(effects).toEqual([{ type: "focus-layer", id: "a" }]);
  });

  it("leaves focus alone when a sheet below the top closes", () => {
    const { effects } = runSheets([
      { type: "open", id: "a", kind: "modal", source: opener },
      { type: "open", id: "b", kind: "modal" },
      { type: "close", id: "a" },
      { type: "close", id: "missing" },
    ]);
    expect(effects).toEqual([]);
  });

  it("does nothing on an empty stack", () => {
    expect(sheetLayerReducer(SHEET_LAYERS_EMPTY, { type: "escape" }).effects).toEqual([]);
  });

  it("orders layers for app-shell with the same comparison", () => {
    const ranked = [
      { rank: 1, seq: 0 },
      { rank: 0, seq: 2 },
      { rank: 0, seq: 1 },
    ].toSorted(compareSheetLayers);
    expect(ranked).toEqual([
      { rank: 0, seq: 1 },
      { rank: 0, seq: 2 },
      { rank: 1, seq: 0 },
    ]);
    expect([sheetRank("modal"), sheetRank("confirm"), sheetRank("confirm", -3)]).toEqual([
      0, 1, -3,
    ]);
  });

  it.each([
    ["an unknown event", { type: "peel" }, /unknown event "peel"/],
    [
      "a rank that is not finite",
      { type: "open", id: "a", kind: "modal", rank: Number.NaN },
      /not finite/,
    ],
  ])("throws on %s from an untyped caller", (_name, event, message) => {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- hostile input from an untyped caller
    const call = (): unknown => sheetLayerReducer(SHEET_LAYERS_EMPTY, event as SheetLayerEvent);
    expect(call).toThrow(InvariantError);
    expect(call).toThrow(message);
  });
});

describe("openRowReducer", () => {
  it("keeps one row open: opening another closes the first", () => {
    const first = openRowReducer(OPEN_ROW_NONE, { type: "open", id: "a", side: "lead" });
    expect(first.effects).toEqual([]);
    const second = openRowReducer(first.state, { type: "open", id: "b", side: "trail" });
    expect(second.state.open).toEqual({ id: "b", side: "trail" });
    expect(second.effects).toEqual([{ type: "close", id: "a" }]);
  });

  it("a press elsewhere or a scroll puts the open row away", () => {
    const open = openRowReducer(OPEN_ROW_NONE, { type: "open", id: "a", side: "trail" }).state;
    expect(openRowReducer(open, { type: "away" })).toEqual({
      state: OPEN_ROW_NONE,
      effects: [{ type: "close", id: "a" }],
    });
    expect(openRowReducer(OPEN_ROW_NONE, { type: "away" }).effects).toEqual([]);
  });

  it.each(["close", "gone"] as const)("%s clears only the open row, with no effect", (type) => {
    const open = openRowReducer(OPEN_ROW_NONE, { type: "open", id: "a", side: "lead" }).state;
    expect(openRowReducer(open, { type, id: "b" }).state).toBe(open);
    expect(openRowReducer(open, { type, id: "a" })).toEqual({ state: OPEN_ROW_NONE, effects: [] });
  });

  it("reopening the open row on the other side closes nothing", () => {
    const open = openRowReducer(OPEN_ROW_NONE, { type: "open", id: "a", side: "lead" }).state;
    expect(openRowReducer(open, { type: "open", id: "a", side: "trail" }).effects).toEqual([]);
  });
});

function runNotices(events: readonly NoticeEvent[]): {
  state: NoticeState;
  effects: NoticeEffect[];
} {
  let state = NOTICE_NONE;
  const effects: NoticeEffect[] = [];
  for (const e of events) {
    const step = noticeReducer(state, e);
    state = step.state;
    effects.push(...step.effects);
  }
  return { state, effects };
}

describe("noticeReducer", () => {
  it("starts a toast's timer at NOTICE_MS, longer when destructive", () => {
    expect(runNotices([{ type: "show", id: "a", now: 0 }]).effects).toEqual([
      { type: "timer", id: "a", ms: NOTICE_MS.standard, timer: 1 },
    ]);
    expect(runNotices([{ type: "show", id: "a", now: 0, destructive: true }]).effects).toEqual([
      { type: "timer", id: "a", ms: NOTICE_MS.destructive, timer: 1 },
    ]);
    expect(runNotices([{ type: "show", id: "a", now: 0, ms: null }]).effects).toEqual([]);
  });

  it("shows one toast: a newer one evicts the shown one with a dismiss", () => {
    const { state, effects } = runNotices([
      { type: "show", id: "a", now: 0 },
      { type: "show", id: "b", now: 1000 },
    ]);
    expect(state.shown?.id).toBe("b");
    expect(effects).toEqual([
      { type: "timer", id: "a", ms: 5000, timer: 1 },
      { type: "cancel-timer", id: "a" },
      { type: "dismiss", id: "a", reason: "evicted" },
      { type: "timer", id: "b", ms: 5000, timer: 2 },
    ]);
  });

  it("evicts a toast without a timer with a dismiss too", () => {
    const { effects } = runNotices([
      { type: "show", id: "a", now: 0, ms: null },
      { type: "show", id: "b", now: 10 },
    ]);
    expect(effects).toEqual([
      { type: "dismiss", id: "a", reason: "evicted" },
      { type: "timer", id: "b", ms: 5000, timer: 1 },
    ]);
  });

  it("showing the shown toast again restarts it without an eviction", () => {
    const { effects } = runNotices([
      { type: "show", id: "a", now: 0 },
      { type: "show", id: "a", now: 2000 },
    ]);
    expect(effects.filter((e) => e.type === "dismiss")).toEqual([]);
    expect(effects.at(-1)).toEqual({ type: "timer", id: "a", ms: 5000, timer: 2 });
  });

  it("pauses while hovered or focused and resumes with the time left", () => {
    const { effects } = runNotices([
      { type: "show", id: "a", now: 0 },
      { type: "hold", id: "a", hold: "hover", on: true, now: 2000 },
      { type: "hold", id: "a", hold: "focus", on: true, now: 2500 },
      { type: "hold", id: "a", hold: "hover", on: false, now: 4000 },
      { type: "hold", id: "a", hold: "focus", on: false, now: 9000 },
    ]);
    expect(effects).toEqual([
      { type: "timer", id: "a", ms: 5000, timer: 1 },
      { type: "cancel-timer", id: "a" },
      { type: "timer", id: "a", ms: 3000, timer: 2 },
    ]);
  });

  it("runs the timer only once armed", () => {
    const { effects } = runNotices([
      { type: "show", id: "undo", now: 0, armed: false, destructive: true },
      { type: "arm", id: "undo", now: 400 },
    ]);
    expect(effects).toEqual([{ type: "timer", id: "undo", ms: 8000, timer: 1 }]);
  });

  it("a timeout dismisses the shown toast; one for another id does nothing", () => {
    const shown = runNotices([{ type: "show", id: "a", now: 0 }]).state;
    expect(noticeReducer(shown, { type: "timeout", id: "a", timer: 1 })).toEqual({
      state: { shown: null, timers: 1 },
      effects: [{ type: "dismiss", id: "a", reason: "timeout" }],
    });
    expect(noticeReducer(shown, { type: "timeout", id: "old", timer: 1 }).state).toBe(shown);
  });

  it.each([
    [
      "an earlier timer of a restarted toast",
      [
        { type: "show", id: "a", now: 0 },
        { type: "show", id: "a", now: 1000 },
      ],
      1,
    ],
    [
      "the timer of a toast that was evicted and shown again",
      [
        { type: "show", id: "a", now: 0 },
        { type: "show", id: "b", now: 100 },
        { type: "show", id: "a", now: 200 },
      ],
      1,
    ],
    [
      "a timer cancelled by a pause and resumed",
      [
        { type: "show", id: "a", now: 0 },
        { type: "hold", id: "a", hold: "hover", on: true, now: 1000 },
        { type: "hold", id: "a", hold: "hover", on: false, now: 2000 },
      ],
      1,
    ],
    [
      "any timer while the toast is held",
      [
        { type: "show", id: "a", now: 0 },
        { type: "hold", id: "a", hold: "focus", on: true, now: 1000 },
      ],
      1,
    ],
    ["any timer before the toast is armed", [{ type: "show", id: "a", now: 0, armed: false }], 1],
  ] as const)("ignores a late timeout of %s", (_name, events, timer) => {
    const { state } = runNotices(events);
    expect(noticeReducer(state, { type: "timeout", id: "a", timer })).toEqual({
      state,
      effects: [],
    });
  });

  it("a person's dismissal cancels the timer and tells the owner", () => {
    const shown = runNotices([{ type: "show", id: "a", now: 0 }]).state;
    expect(noticeReducer(shown, { type: "dismiss", id: "a" })).toEqual({
      state: { shown: null, timers: 1 },
      effects: [
        { type: "cancel-timer", id: "a" },
        { type: "dismiss", id: "a", reason: "person" },
      ],
    });
  });

  it("closing the shown toast cancels its timer without telling its owner", () => {
    const shown = runNotices([{ type: "show", id: "a", now: 0 }]).state;
    expect(noticeReducer(shown, { type: "close", id: "a" })).toEqual({
      state: { shown: null, timers: 1 },
      effects: [{ type: "cancel-timer", id: "a" }],
    });
  });

  it.each([
    ["an unknown event", { type: "flash", id: "a" }, /unknown event "flash"/],
    ["a negative duration", { type: "show", id: "a", now: 0, ms: -1 }, /duration -1/],
    ["a time that is not finite", { type: "show", id: "a", now: Number.NaN }, /now NaN/],
  ])("throws on %s from an untyped caller", (_name, event, message) => {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- hostile input from an untyped caller
    const call = (): unknown => noticeReducer(NOTICE_NONE, event as NoticeEvent);
    expect(call).toThrow(InvariantError);
    expect(call).toThrow(message);
  });
});

describe("roving", () => {
  const four = [false, true, false, false];
  it.each([
    ["ArrowRight skips a disabled item", 0, "ArrowRight", "horizontal", false, "ltr", 2],
    ["ArrowLeft skips back", 2, "ArrowLeft", "horizontal", false, "ltr", 0],
    ["the last item stays without wrap", 3, "ArrowRight", "horizontal", false, "ltr", 3],
    ["the last item wraps to the first", 3, "ArrowRight", "horizontal", true, "ltr", 0],
    ["the first item wraps to the last", 0, "ArrowLeft", "horizontal", true, "ltr", 3],
    ["ArrowLeft moves forward right to left", 0, "ArrowLeft", "horizontal", false, "rtl", 2],
    ["ArrowDown in a vertical list", 2, "ArrowDown", "vertical", false, "ltr", 3],
    ["ArrowRight is not a key of a vertical list", 2, "ArrowRight", "vertical", false, "ltr", null],
    ["both axes move", 2, "ArrowUp", "both", false, "ltr", 0],
    ["Home goes to the first enabled item", 3, "Home", "horizontal", false, "ltr", 0],
    ["End goes to the last enabled item", 0, "End", "vertical", false, "ltr", 3],
    ["a letter is not a roving key", 0, "a", "both", true, "ltr", null],
    ["nothing focused yet, forward", -1, "ArrowRight", "horizontal", false, "ltr", 0],
    ["nothing focused yet, back", -1, "ArrowLeft", "horizontal", false, "ltr", 3],
  ] as const)("%s", (_name, index, key, orientation, wrap, dir, want) => {
    expect(roving({ index, disabled: four, key, orientation, wrap, dir })).toBe(want);
  });

  it("finds nothing when every item is disabled", () => {
    const off = [true, true];
    expect(roving({ index: -1, disabled: off, key: "Home", orientation: "both", wrap: true })).toBe(
      null,
    );
    expect(
      roving({ index: 0, disabled: off, key: "ArrowDown", orientation: "both", wrap: true }),
    ).toBe(null);
  });

  it("throws on an index outside the items", () => {
    expect(() =>
      roving({ index: 4, disabled: four, key: "End", orientation: "both", wrap: false }),
    ).toThrow(InvariantError);
  });
});
