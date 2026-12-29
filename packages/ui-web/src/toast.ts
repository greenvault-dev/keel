// Where a toast stands. It floats over the page, so it keeps clear of what is being read, pressed or written.

import { type RefObject, useLayoutEffect, useRef } from "react";
import { FOCUSABLE, LAYER } from "./focus.ts";
import { pointed, settleNotices } from "./notices.ts";
import { useUi } from "./provider.tsx";

/** What stands at the bottom edge of a page and may not be covered. */
const FOOT = ".ui-composer,.ui-page-notices";

function overlaps(a: DOMRect, b: DOMRect) {
  return (
    b.height > 0 && b.left < a.right && b.right > a.left && b.top < a.bottom && b.bottom > a.top
  );
}
function boxes(selector: string) {
  return Array.from(document.querySelectorAll(selector), (el) => el.getBoundingClientRect());
}
const area = (el: Element) => el.clientWidth * el.clientHeight;
/** The largest page on screen. What is said about it stands on its middle line, as its own notices do. */
function mainPage() {
  return Array.from(document.querySelectorAll(".ui-page"))
    .filter((el) => area(el) && !el.closest(LAYER))
    .reduce<Element | undefined>((a, b) => (a && area(a) >= area(b) ? a : b), undefined);
}
/** What has the focus, unless it is a text that fills its page or the toast itself. */
function focusBox(toast: Element) {
  const { activeElement: at } = document;
  if (!at?.matches(FOCUSABLE) || at.matches("[contenteditable]") || toast.contains(at)) return [];
  return [at.getBoundingClientRect()];
}

/** `wait` tells that a layer has its place, so nobody can read it. */
export function useToastPlace(
  box: RefObject<HTMLElement | null>,
  on: boolean,
  wait: (waiting: boolean) => void,
): void {
  const { form, scheduler, viewport, portal } = useUi();
  const waits = useRef(wait);
  waits.current = wait;
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !on) return undefined;
    // A preview has a frame of its own.
    const alone = !el.closest(".ui-scoped");
    /** Puts it over the ones of these that stand where it would be. */
    function above(others: readonly DOMRect[]) {
      if (!el) return;
      el.dataset["edge"] = "bottom";
      el.style.removeProperty("--ui-toast-lift");
      const at = el.getBoundingClientRect(),
        tops = others.filter((other) => overlaps(at, other)).map(({ top }) => top);
      if (tops.length)
        el.style.setProperty(
          "--ui-toast-lift",
          "calc(" + (at.bottom - Math.min(...tops)) + "px + var(--ui-space-2))",
        );
    }
    function stand(edge: "top" | "bottom") {
      if (!el) return true;
      if (edge === "bottom") above(boxes(FOOT));
      else el.dataset["edge"] = edge;
      const now = el.getBoundingClientRect();
      return ![...boxes(LAYER), ...focusBox(el)].some((other) => overlaps(now, other));
    }
    /** On a phone it stays at the bottom, on top of a sheet that rises there. False when that leaves it no room. The top
     * is no place for it: the title and the menu of the page stand there. */
    function standOnPhone() {
      if (!el) return true;
      const layers = boxes(LAYER).filter((layer) => layer.height > 0);
      above([...boxes(FOOT), ...layers, ...focusBox(el)]);
      const now = el.getBoundingClientRect(),
        taken = [...layers, ...boxes(".ui-bar[data-edge='top']")];
      return !layers.length || (now.top >= 0 && !taken.some((other) => overlaps(now, other)));
    }
    /** Without this height a card has no other place. The toast waits until it is gone. */
    const card = () => {
      const now = el.getBoundingClientRect();
      return boxes(".ui-popover").some((other) => overlaps(now, other));
    };
    function stands() {
      if (!el) return true;
      if (form === "phone") return standOnPhone();
      // It stays where it is as long as it covers nothing there.
      if (stand(el.dataset["edge"] === "top" ? "top" : "bottom") || stand("top")) return true;
      stand("bottom");
      return !card();
    }
    function place() {
      if (!el) return;
      const { edge } = el.dataset,
        lift = el.style.getPropertyValue("--ui-toast-lift"),
        before = el.getBoundingClientRect();
      const page = alone && mainPage()?.getBoundingClientRect();
      if (page) {
        el.style.setProperty("--ui-toast-left", page.left + "px");
        el.style.setProperty("--ui-toast-right", innerWidth - page.right + "px");
      }
      const waiting = !stands();
      const now = el.getBoundingClientRect();
      // What it stood on has gone. Its button does not go where that one was just pressed.
      if (!waiting && edge && now.top > before.top && !pointed(before) && pointed(now)) {
        el.dataset["edge"] = edge;
        el.style.setProperty("--ui-toast-lift", lift);
      }
      if (waiting) el.dataset["waiting"] = "true";
      else delete el.dataset["waiting"];
      waits.current(waiting);
      settleNotices();
    }
    let cancel = () => {};
    const resize = new ResizeObserver(place),
      moves = new MutationObserver(later);
    /** Goes along with the layers until they stand still. A menu has its place one frame after it was added. */
    function follow(before?: string) {
      cancel = scheduler.request(() => {
        const now = JSON.stringify(boxes(LAYER));
        place();
        if (now !== before) follow(now);
      });
    }
    function later() {
      cancel();
      // A sheet says in its state that it begins to move.
      for (const layer of document.querySelectorAll(LAYER)) {
        moves.observe(layer, { attributeFilter: ["data-state"] });
        resize.observe(layer);
      }
      follow();
    }
    place();
    later();
    const layers = new MutationObserver(later);
    for (const part of document.querySelectorAll(FOOT + ",.ui-page")) resize.observe(part);
    layers.observe(portal ?? document.body, { childList: true });
    document.addEventListener("focusin", place);
    return () => {
      cancel();
      resize.disconnect();
      moves.disconnect();
      layers.disconnect();
      document.removeEventListener("focusin", place);
      queueMicrotask(settleNotices);
    };
  }, [box, on, form, scheduler, viewport, portal]);
}
