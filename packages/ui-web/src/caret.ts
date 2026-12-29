// Where the text cursor is on the screen, so a menu opened by a key appears beside it.

import type { MenuPoint } from "@keel-kit/ui-contracts";

function below(r: DOMRect): MenuPoint {
  return { x: r.left, y: r.top, height: r.height };
}
const inside = (v: number, from: number, to: number) => Math.max(from, Math.min(to, v));
/** What decides where a letter of a text field stands. */
const TYPE = [
  "box-sizing",
  "border-width",
  "border-style",
  "padding",
  "font",
  "letter-spacing",
  "word-spacing",
  "text-indent",
  "text-align",
  "text-transform",
  "tab-size",
  "direction",
];
/** A browser does not say where the cursor of a text field is, so a copy of the field is laid out and measured. */
function inField(field: HTMLInputElement | HTMLTextAreaElement): MenuPoint {
  const box = field.getBoundingClientRect(),
    lines = field instanceof HTMLTextAreaElement,
    copy = document.createElement("div"),
    mark = document.createElement("span"),
    style = getComputedStyle(field);
  for (const name of TYPE) copy.style.setProperty(name, style.getPropertyValue(name));
  Object.assign(copy.style, {
    position: "fixed",
    visibility: "hidden",
    top: "0",
    left: "0",
    width: field.offsetWidth + "px",
    whiteSpace: lines ? "pre-wrap" : "pre",
    overflowWrap: "break-word",
  });
  mark.textContent = "\u200b";
  copy.append(field.value.slice(0, field.selectionEnd ?? undefined), mark);
  document.body.append(copy);
  const at = mark.getBoundingClientRect();
  copy.remove();
  const x = inside(box.left + at.left - field.scrollLeft, box.left, box.right);
  if (!lines) return { x, y: box.top, height: box.height };
  const y = inside(box.top + at.top - field.scrollTop, box.top, box.bottom - at.height);
  return { x, y, height: at.height };
}
/** The cursor or selection in the element that has the keyboard. null when that is not text. */
export function caretPoint(el: HTMLElement): MenuPoint | null {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)
    return el.selectionStart === null ? null : inField(el);
  const selection = document.getSelection(),
    focus = selection?.focusNode;
  if (!selection?.rangeCount || !focus || !el.contains(focus)) return null;
  if (selection.isCollapsed && !el.isContentEditable) return null;
  const box = selection.getRangeAt(0).getBoundingClientRect();
  if (box.height) return below(box);
  // An empty line has no box of its own. Its element has.
  return below(
    (focus instanceof Element ? focus : (focus.parentElement ?? el)).getBoundingClientRect(),
  );
}
