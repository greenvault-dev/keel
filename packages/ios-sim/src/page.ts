import type { Locator, Point, Rect } from "@keel-kit/drive";
import type { TapSeen, VisualViewport } from "./core.ts";

// This function runs inside the selected WebKit page. Its arguments are encoded as JSON.
function inPage(action: string, loc?: Locator, at?: Point, text?: string, replace?: boolean) {
  const viewport = window.visualViewport;
  const state = {
    width: viewport?.width ?? innerWidth,
    height: viewport?.height ?? innerHeight,
    offsetTop: viewport?.offsetTop ?? 0,
    offsetLeft: viewport?.offsetLeft ?? 0,
    scale: viewport?.scale ?? 1,
  };
  const host = window as Window & { __keelTap?: TapSeen; __keelRelease?: () => void };
  if (action === "viewport") return state;
  if (action === "seen") {
    const seen = host.__keelTap ?? null;
    host.__keelRelease?.();
    return seen;
  }
  if (action === "calibrate") {
    const shield = document.createElement("div");
    shield.style.cssText = "position:fixed;inset:0;z-index:2147483647;touch-action:none";
    document.documentElement.append(shield);
    delete host.__keelTap;
    const end = () => {
      shield.remove();
      delete host.__keelRelease;
    };
    host.__keelRelease = end;
    shield.addEventListener(
      "touchstart",
      (e) => {
        e.preventDefault();
        e.stopImmediatePropagation();
        const t = e.touches[0];
        if (t) host.__keelTap = { clientX: t.clientX, clientY: t.clientY, matches: true };
      },
      { passive: false, once: true },
    );
    setTimeout(end, 5000);
    return true;
  }
  const find = (): Element | null => {
    if (!loc) return document.activeElement;
    switch (loc.by) {
      case "css":
        return document.querySelector(loc.selector);
      case "point":
        return document.elementFromPoint(loc.at.x, loc.at.y);
      case "id":
        return document.getElementById(loc.id);
      case "label":
        return (
          Array.from(document.querySelectorAll("label")).find(
            (el) => el.textContent.trim() === loc.label,
          )?.control ??
          Array.from(document.querySelectorAll("[aria-label]")).find(
            (el) => el.getAttribute("aria-label") === loc.label,
          ) ??
          null
        );
      case "role":
        return (
          Array.from(document.querySelectorAll("*")).find((el) => {
            const role =
              el.getAttribute("role") ??
              (
                { BUTTON: "button", A: "link", INPUT: "textbox", TEXTAREA: "textbox" } as Record<
                  string,
                  string
                >
              )[el.tagName];
            return (
              role === loc.role &&
              (!loc.name || (el.getAttribute("aria-label") ?? el.textContent.trim()) === loc.name)
            );
          }) ?? null
        );
      case "text":
        return (
          Array.from(document.querySelectorAll("body *"))
            .toReversed()
            .find((el) =>
              loc.exact ? el.textContent.trim() === loc.text : el.textContent.includes(loc.text),
            ) ?? null
        );
    }
    return null;
  };
  if (action === "scroll" && !loc) {
    scrollBy(0, at?.y ?? 0);
    return true;
  }
  const el = find();
  if (!el) return null;
  if (action === "scroll") {
    el.scrollIntoView({ block: "center" });
    return true;
  }
  const input = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
  const read = () => (input ? el.value : el.textContent);
  if (action === "set" || action === "read") {
    if (!input && !(el instanceof HTMLElement && el.isContentEditable)) return null;
    if (action === "set") {
      el.focus();
      const value = (replace ? "" : read()) + (text ?? "");
      if (input)
        Object.getOwnPropertyDescriptor(
          el instanceof HTMLInputElement
            ? HTMLInputElement.prototype
            : HTMLTextAreaElement.prototype,
          "value",
        )?.set?.call(el, value);
      else el.textContent = value;
      el.dispatchEvent(
        new InputEvent("input", { bubbles: true, inputType: "insertText", data: text ?? null }),
      );
    }
    return read();
  }
  const { x, y, width, height } = el.getBoundingClientRect();
  const pt = at ?? { x: x + width / 2, y: y + height / 2 };
  const matches = (target: EventTarget | null) => target instanceof Node && el.contains(target);
  const visible =
    width > 0 &&
    height > 0 &&
    x + width > state.offsetLeft &&
    x < state.offsetLeft + state.width &&
    y + height > state.offsetTop &&
    y < state.offsetTop + state.height &&
    getComputedStyle(el).visibility !== "hidden";
  if (action === "arm") {
    if (!matches(document.elementFromPoint(pt.x, pt.y))) return false;
    delete host.__keelTap;
    const capture = (ev: TouchEvent) => {
      const t = ev.touches[0];
      if (t)
        host.__keelTap = {
          clientX: t.clientX,
          clientY: t.clientY,
          matches: matches(ev.target),
          native: el.tagName === "SELECT",
        };
    };
    document.addEventListener("touchstart", capture, { capture: true, once: true });
    host.__keelRelease = () => {
      document.removeEventListener("touchstart", capture, true);
      delete host.__keelRelease;
    };
    return true;
  }
  return { rect: { x, y, width, height, unit: "css" }, visible, text: read() };
}
export interface PageInfo {
  rect: Rect;
  visible: boolean;
  text: string;
}
export function page(
  action: string,
  loc?: Locator,
  at?: Point,
  text?: string,
  replace?: boolean,
): string {
  return "(" + inPage.toString() + ")(..." + JSON.stringify([action, loc, at, text, replace]) + ")";
}
export type PageViewport = VisualViewport;
