// Where a popover may stand when there is little height.

/** The least height of a card in px: its head, a line or two and its actions. With less room than that beside its
 * place it lies over a part of it. */
const LEAST = 220;
/** What it keeps to its place and to the edge of the window. Together they are the space a side loses. */
export const POPOVER_GAP = 8;

interface Span {
  readonly top: number;
  readonly bottom: number;
}
/**
 * The span that a card stands above or below of, for the place it points to. `space` is what can be seen, and `height`
 * what the card needs to show everything. A place that is scrolled away counts as the edge where it went. The side
 * with less room is covered by the span, so the card takes the other one.
 */
export function popoverSpan(place: Span, space: Span, height: number, above: boolean): Span {
  const inside = (y: number) => Math.min(Math.max(y, space.top), space.bottom);
  const top = inside(place.top),
    bottom = inside(place.bottom);
  const over = top - space.top - 2 * POPOVER_GAP,
    under = space.bottom - bottom - 2 * POPOVER_GAP;
  if ((above ? over : under) >= height) return { top, bottom };
  const least = Math.min(height, LEAST, space.bottom - space.top - 2 * POPOVER_GAP);
  return over > under
    ? { top: space.top + 2 * POPOVER_GAP + Math.max(over, least), bottom: space.bottom }
    : { top: space.top, bottom: space.bottom - 2 * POPOVER_GAP - Math.max(under, least) };
}
