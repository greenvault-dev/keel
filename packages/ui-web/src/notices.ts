// Which notice of a page is on screen. One at a time, and never with a button where another one was just pressed.

/** How long the place of a tap counts as pressed, in ms. A second tap that was meant for the same button comes by then. */
const TAP_MS = 600;

interface Point {
  readonly x: number;
  readonly y: number;
}
let pointer: Point | undefined;
let tapped: ReturnType<typeof setTimeout> | undefined;
const watching = new Set<() => void>();
/** Something that a notice makes room for came, went or moved, or the pointer did. */
export function settleNotices(): void {
  for (const settle of watching) settle();
}
function moved(e: PointerEvent) {
  clearTimeout(tapped);
  // What stands there now is what gets pressed. It can be gone a moment later.
  if (e.type === "pointerdown") settleNotices();
  pointer = { x: e.clientX, y: e.clientY };
  if (e.pointerType !== "mouse") tapped = setTimeout(left, TAP_MS);
  if (e.type === "pointermove") settleNotices();
}
/** The keyboard is in use, or the finger has gone. */
function left() {
  pointer = undefined;
  settleNotices();
}
/** Calls `settle` whenever a notice may have to change, for as long as it watches. */
export function watchNotices(settle: () => void): () => void {
  if (!watching.size) {
    document.addEventListener("pointermove", moved, true);
    document.addEventListener("pointerdown", moved, true);
    document.addEventListener("keydown", left, true);
  }
  watching.add(settle);
  return () => {
    watching.delete(settle);
    if (watching.size) return;
    document.removeEventListener("pointermove", moved, true);
    document.removeEventListener("pointerdown", moved, true);
    document.removeEventListener("keydown", left, true);
    clearTimeout(tapped);
    pointer = undefined;
  };
}
/** Whether the pointer rests on this place. */
export function pointed(place: DOMRect | undefined): boolean {
  return (
    !!pointer &&
    !!place &&
    pointer.x >= place.left &&
    pointer.x <= place.right &&
    pointer.y >= place.top &&
    pointer.y <= place.bottom
  );
}
/** The hint of a mode stays as long as the mode does, so it lets the others go first. */
const standing = (notice: Element) =>
  !notice.hasAttribute("data-tone") && !notice.querySelector('[data-part="dismiss"]');

/**
 * Keeps one of the notices in this box on screen, the one that came last. The others wait out of sight until it is gone.
 * With little height it also waits for a card and for a toast. It stays while somebody is on it, and the next one comes
 * when the pointer has left that place.
 */
export function showOneNotice(box: HTMLElement, low: () => boolean): () => void {
  let shown: Element | undefined,
    /** Where the last thing stood that this one follows. */
    place: DOMRect | undefined;
  function show(notice: Element | undefined) {
    shown = notice;
    for (const each of box.children) {
      if (each === notice) each.removeAttribute("data-waiting");
      else each.setAttribute("data-waiting", "true");
    }
  }
  function settle() {
    if (!pointed(place)) place = undefined;
    const all = Array.from(box.children);
    if (!all.length) return;
    if (shown?.parentElement !== box) shown = undefined;
    const first = low()
      ? document.querySelector(
          '.ui-popover:not([hidden]),.ui-notice[data-placement="toast"]:not([data-waiting])',
        )
      : null;
    if (shown?.contains(document.activeElement)) show(shown);
    else if (first) show(undefined);
    else if (!shown || !pointed(place)) {
      show(all.findLast((notice) => !standing(notice)) ?? all.at(-1));
      if (pointed(place) && pointed(shown?.getBoundingClientRect())) show(undefined);
    }
    const stands = shown ?? first;
    if (stands) place = stands.getBoundingClientRect();
  }
  settle();
  const come = new MutationObserver(settle);
  come.observe(box, { childList: true });
  const stop = watchNotices(settle);
  return () => {
    come.disconnect();
    stop();
  };
}
