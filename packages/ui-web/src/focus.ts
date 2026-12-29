// Where keyboard focus goes when a layer opens or closes, or when the control that has it goes away.

export const FOCUSABLE: string = ["button", "input", "textarea", "select", "a[href]"]
  .map((tag) => tag + ":not(:disabled,[tabindex='-1'])")
  .concat("[tabindex='0']", "[contenteditable='true']")
  .join();
/** Everything that opens over a page. */
export const LAYER = ".ui-sheet,.ui-drawer,.ui-popover,.ui-peek,.ui-menu";
/** The larger parts of a page. Their first control has nothing to do with the one that went away. */
const PANE = ".ui-page,.ui-page-frame,.ui-dock,.ui-main,.ui-shell-nav,.ui-virtual-list";
const DRAFT = ".ui-draft";
/** What a pane is there for: the message box of a chat, the text of a report. */
const MAIN = DRAFT + ",[contenteditable='true']";
/** What keeps the focus to itself when a control in it goes away. */
const PART =
  PANE +
  "," +
  LAYER +
  ",.ui-card,.ui-decision,.ui-notice,.ui-menu-target,.ui-section,.ui-list,.ui-form,.ui-toolbar,.ui-bar";
const ROW_OF_BUTTONS = ".ui-toolbar,.ui-bar";
let keyboard = true,
  /** The last press was a finger's. A text field that takes the focus would bring up its keyboard. */
  touch = false;
/** Whether the person used the keyboard last, and not the mouse or a finger. */
export function byKeyboard(): boolean {
  return keyboard;
}
/** The focused control wears its ring only for the keyboard, also when the page moved the focus after a press. */
function use(next: boolean) {
  if (next === keyboard) return;
  keyboard = next;
  const { style } = document.documentElement;
  if (next) style.removeProperty("--ui-ring");
  else style.setProperty("--ui-ring", "transparent");
}

/** True when a key press would go nowhere: focus is on the page body, or in something turned off, hidden or inert. */
export function focusLost(): boolean {
  const { activeElement: at, body } = document;
  return !at || at === body || !usable(at);
}
function usable(el: Element) {
  return el.isConnected && !el.matches(":disabled") && !el.closest("[hidden],[inert]");
}
/** Focuses it without moving the page. False when it does not take the focus. */
function take(el: Element | null | undefined) {
  if (el instanceof HTMLElement) el.focus({ preventScroll: true });
  return !!el && document.activeElement === el;
}

/** Focuses the first control inside that takes it. */
export function focusFirst(root: Element | null | undefined): boolean {
  for (const el of root?.querySelectorAll(FOCUSABLE) ?? []) if (take(el)) return true;
  return false;
}

/** The stops of the Tab key inside, in its order. */
export function tabStops(root: Element | null): readonly HTMLElement[] {
  const all = root?.querySelectorAll<HTMLElement>(FOCUSABLE + ",iframe") ?? [];
  return [...all].filter((el) => usable(el) && el.getClientRects().length > 0);
}
const ROUND = ".ui-sheet:not([data-column]),.ui-drawer,.ui-popover",
  TOAST = ".ui-notice[data-placement='toast']:not([data-waiting])";
/**
 * A layer over the page keeps the Tab key. A column stands beside the page and is a part of it. A toast belongs to
 * the round of the layer, between its last stop and its first one, because the page below is out of reach. In
 * between, the browser knows the way.
 */
function goRound(e: KeyboardEvent) {
  const { activeElement: at } = document;
  if (e.key !== "Tab" || e.altKey || e.ctrlKey || e.metaKey || !at) return;
  const inToast = at.closest(TOAST) !== null,
    layer = inToast
      ? [...document.querySelectorAll(ROUND)].findLast((el) => usable(el) && tabStops(el).length)
      : at.closest(ROUND);
  if (!layer) return;
  const own = tabStops(layer),
    toast = tabStops(document.querySelector(TOAST)),
    round = [...own, ...toast],
    from = round.findIndex((stop) => stop === at);
  // The layer itself has the focus after it opened with nothing to press first.
  if (from < 0 && !(at === layer && e.shiftKey)) return;
  const to = from < 0 ? round.length - 1 : from + (e.shiftKey ? -1 : 1);
  if (from >= 0 && round[to] && from < own.length === to < own.length) return;
  e.preventDefault();
  e.stopPropagation();
  round.at(to % round.length)?.focus();
}

/** Selects the value a field of one line opened with, so that typing replaces it. */
export function selectValue(): void {
  const { activeElement: at } = document;
  if (at instanceof HTMLInputElement && at.matches("[type='text'],:not([type])")) at.select();
}

/** The controls behind an element that is about to go away, in the order of the Tab key. */
export function controlsAfter(el: Element): readonly HTMLElement[] {
  const all = el.ownerDocument.querySelectorAll<HTMLElement>(FOCUSABLE);
  return [...all].filter(
    (at) => !el.contains(at) && el.compareDocumentPosition(at) & Node.DOCUMENT_POSITION_FOLLOWING,
  );
}

/** An element and what was around it, kept because the element itself may be gone when the focus is needed. */
export interface Place {
  /** The element and everything it lies in. */
  readonly trail: readonly Element[];
  /** The controls in front of it, the nearest first. */
  readonly before: readonly HTMLElement[];
  /** Where the layer it lies in was opened from. */
  readonly from: readonly Place[];
}
const origins = new WeakMap<Element, readonly Place[]>();
export function placeOf(el: Element | null | undefined): Place | undefined {
  if (!el || el === document.body) return undefined;
  const trail: Element[] = [];
  for (let at: Element | null = el; at; at = at.parentElement) trail.push(at);
  const before: HTMLElement[] = [];
  for (const at of document.querySelectorAll<HTMLElement>(FOCUSABLE)) {
    if (at === el || at.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING) break;
    before.unshift(at);
  }
  const layer = el.closest(LAYER);
  return { trail, before, from: (layer && origins.get(layer)) || [] };
}
/** Remembers what a layer was opened from, for the layers that are opened from it in turn. */
export function openedFrom(layer: Element, places: readonly Place[]): void {
  origins.set(layer, places);
}

/** The place a control had, or the one its layer was opened from when that has gone as well. */
function standing(place: Place): Place | undefined {
  const layer = place.trail.find((at) => at.matches(LAYER));
  return layer && !layer.isConnected ? place.from.map(standing).find((at) => at) : place;
}
/** Gives lost focus to one of these places, or to what is left around the first of them. */
export function returnFocus(places: readonly Place[]): void {
  for (const { trail } of places) {
    const [el] = trail;
    if (!focusLost()) return;
    if (el && usable(el) && (take(el) || focusFirst(el))) return;
    // Marked words take no focus themselves. The text they are in does.
    take(trail.find((at) => usable(at) && at.matches(FOCUSABLE)));
  }
  for (const place of places) {
    if (!focusLost()) return;
    const left = standing(place);
    if (left && left !== place) returnFocus([left]);
    else settle(place, !touch, true);
  }
}
/** Focuses the nearest message box or text around a control that went away. */
function takeMain(trail: readonly Element[], main = MAIN) {
  for (const around of trail)
    for (const at of usable(around) ? around.querySelectorAll(main) : [])
      if (usable(at) && at.getClientRects().length) return take(at);
  return false;
}
/**
 * Gives lost focus to what stands in the place of a control that went away, in the same card, row or bar. Of a whole
 * pane its text or message box takes it, and not the button that happens to be near. Where there is none, the part
 * itself does. After a layer that was opened from a bar, the pane under the bar counts. Without `control` only the
 * part takes it: after a tap a text field would bring up the keyboard of a phone.
 */
function settle({ trail, before }: Place, control: boolean, opened = false) {
  // Whoever answered a question in a chat goes on in its message box, wherever the answer stands by then.
  if (control && trail.some((at) => at.matches(".ui-decision")) && takeMain(trail, DRAFT)) return;
  const near = before.find(usable),
    part =
      trail.find(
        (at) => usable(at) && at.matches(PART) && !(opened && at.matches(ROW_OF_BUTTONS)),
      ) ??
      near?.closest(PANE) ??
      document.querySelector(".ui-main .ui-page,.ui-page");
  const inside = (at: Element) => usable(at) && (!part || part.contains(at)),
    pane = part?.matches(PANE);
  const known = before.find(inside);
  // What went away with everything around it has no place in a pane any more.
  const lost = !known && pane && before.some((at) => !at.isConnected);
  if (control) {
    if (part && pane && take([...part.querySelectorAll(MAIN)].find(inside))) return;
    const all = [...(part ?? document).querySelectorAll<HTMLElement>(FOCUSABLE)].filter(inside);
    const next = all[known ? all.indexOf(known) + 1 : 0];
    if (!lost && (take(next) || take(known))) return;
  }
  if (!(part instanceof HTMLElement) || take(part)) return;
  // It takes the focus only in place of the control and is no stop of its own.
  part.tabIndex = -1;
  part.addEventListener("blur", () => part.removeAttribute("tabindex"), { once: true });
  take(part);
}

let keepers = 0,
  stop = () => {};
const inNotice = (el: Element) => el.closest(".ui-notice") !== null;
/** Keeps the keyboard's place on the page for as long as someone asks for it. */
export function keepFocus(): () => void {
  if (keepers++ === 0) stop = watch();
  return () => {
    if (--keepers === 0) stop();
  };
}
function watch() {
  const root = document.documentElement;
  let held: Place | undefined,
    /** What had the focus before it went into a notice. That is a short way off some other work. */
    work: Element | undefined,
    /** It was scrolled out of view. A list then drops its row, and no other row stands in its place. */
    away = false,
    /** The last key was Tab, so what comes next has the focus from the keyboard. */
    tabbed = false,
    framed: HTMLElement | undefined;
  const recover = () => {
    const place = held;
    if (!place || !focusLost()) return;
    const [el] = place.trail;
    // It only moved to another place on the page.
    if (el && usable(el) && take(el)) return;
    held = undefined;
    // A notice speaks about its page, so the page goes on with it. The keyboard only came past the last control.
    if (
      el &&
      byKeyboard() &&
      inNotice(el) &&
      takeMain(place.trail.filter((at) => at.matches(".ui-page-frame")))
    )
      return;
    if (work && usable(work) && take(work)) return;
    const left = standing(place);
    if (left !== place) returnFocus(left ? [left] : []);
    if (focusLost()) settle(left ?? place, byKeyboard() && !away);
  };
  const enter = ({ target, relatedTarget: before }: FocusEvent) => {
    const at = target instanceof Element ? target : undefined;
    delete framed?.dataset.focused;
    held = placeOf(at);
    away = false;
    if (!at || !inNotice(at)) work = undefined;
    else if (before instanceof Element && !inNotice(before)) work = before;
  };
  const leave = ({ relatedTarget }: FocusEvent) => {
    // On its way to another control the focus is on nothing for a moment. That control has the place from here on.
    if (relatedTarget) held = undefined;
    if (relatedTarget || !document.hasFocus()) return;
    const place = held;
    held = undefined;
    // Some browsers report a control that is removed or turned off, just before it is.
    queueMicrotask(() => {
      const el = place?.trail[0];
      if (!held && el && !usable(el)) {
        held = place;
        queueMicrotask(recover);
      }
    });
  };
  const scroll = ({ target }: Event) => {
    const el = held?.trail[0];
    if (!el?.isConnected || !(target instanceof Element) || !target.contains(el)) return;
    const at = el.getBoundingClientRect(),
      port = target.getBoundingClientRect();
    away = at.bottom < port.top || at.top > port.bottom;
  };
  // A document in a frame takes the focus out of sight of this one, and no browser gives the frame a ring for it.
  const frame = () => {
    const { activeElement: at } = document;
    if (!tabbed || !(at instanceof HTMLIFrameElement)) return;
    framed = at;
    framed.dataset.focused = "true";
  };
  const key = (e: KeyboardEvent) => {
    const { key: name } = e;
    tabbed = name === "Tab";
    if (!["Shift", "Control", "Alt", "Meta"].includes(name)) {
      use(true);
      touch = false;
    }
    goRound(e);
  };
  const press = ({ pointerType }: PointerEvent) => {
    tabbed = false;
    touch = pointerType === "touch";
    use(false);
  };
  // A layer that closes in the same step knows better where to go, so it goes first.
  const changes = new MutationObserver(() => {
    if (held && focusLost()) queueMicrotask(recover);
  });
  changes.observe(root, {
    childList: true,
    subtree: true,
    attributeFilter: ["disabled", "hidden", "inert"],
  });
  document.addEventListener("focusin", enter);
  // Before the page's own handlers, which may change the page while the focus is on its way.
  document.addEventListener("focusout", leave, true);
  document.addEventListener("scroll", scroll, true);
  document.addEventListener("keydown", key, true);
  document.addEventListener("pointerdown", press, true);
  window.addEventListener("blur", frame);
  return () => {
    changes.disconnect();
    use(true);
    document.removeEventListener("focusin", enter);
    document.removeEventListener("focusout", leave, true);
    document.removeEventListener("scroll", scroll, true);
    document.removeEventListener("keydown", key, true);
    document.removeEventListener("pointerdown", press, true);
    window.removeEventListener("blur", frame);
  };
}
