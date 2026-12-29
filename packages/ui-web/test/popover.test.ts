import { expect, it } from "vitest";
import { popoverSpan } from "../src/popover.ts";

const space = { top: 60, bottom: 390 };
/** The room a card gets above and below the span, between the gaps. */
function room(top: number, bottom: number, height: number, above = false) {
  const span = popoverSpan({ top, bottom }, space, height, above);
  return { above: span.top - space.top - 16, below: space.bottom - span.bottom - 16 };
}
it("gives a card the side it asks for where it fits, and else the one with more room", () => {
  expect(popoverSpan({ top: 100, bottom: 120 }, space, 240, false)).toEqual({
    top: 100,
    bottom: 120,
  });
  expect(room(300, 320, 220)).toEqual({ above: 224, below: -16 });
  expect(room(100, 120, 300, true)).toEqual({ above: -16, below: 254 });
});
it("lets a card lie over its place where both sides are too low for its actions", () => {
  expect(room(95, 255, 300)).toEqual({ above: -16, below: 220 });
  expect(room(95, 255, 150)).toEqual({ above: -16, below: 150 });
});
it("keeps a card in view when its place is scrolled away", () => {
  expect(popoverSpan({ top: -90, bottom: -70 }, space, 200, false)).toEqual({
    top: 60,
    bottom: 60,
  });
  expect(room(600, 620, 200)).toEqual({ above: 314, below: -16 });
});
