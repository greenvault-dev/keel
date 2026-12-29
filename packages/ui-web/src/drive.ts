import { calibration } from "@keel-kit/motion";
import * as U from "@keel-kit/ui-contracts";
import type { PointerTrace } from "@keel-kit/ui-contracts/testing/harness";

interface Driver {
  id: U.PrimitiveId | "app";
  p: Record<string, unknown>;
  container: HTMLElement;
  highlighter: U.Highlighter | undefined;
  root(this: void): HTMLElement;
  target(this: void, part: string): HTMLElement;
  pointer(this: void, trace: PointerTrace): Promise<void>;
  key(this: void, k: string): Promise<void>;
  advance(this: void, ms: number): Promise<void>;
  refresh(this: void): void;
  focus(this: void): void;
  emit(this: void, el: HTMLElement, type: string): void;
}

/** Drive a catalogue state using the harness clock or the browser's real frames. */
export async function driveSpecimen(
  state: string,
  {
    id,
    p,
    container,
    highlighter,
    root,
    target,
    pointer,
    key,
    advance,
    refresh,
    focus,
    emit,
  }: Driver,
): Promise<void> {
  const down = { type: "down", x: 0, y: 0, t: 0 } as const;
  if (state === "highlight" && p.anchor)
    highlighter?.highlight(U.anchorRef(String(Reflect.get(Object(p.anchor), "id"))), 500);
  if (state === "pressed" || state === "held") {
    await pointer([down]);
    if (state === "held") await advance(calibration.LONG_PRESS_MS + 1);
  }
  if (state === "focused") focus();
  if (state === "over") emit(root(), "dragover");
  if (state === "dismissing") await key("Escape");
  if (id === "notice" && state !== "entering") {
    await advance(20);
    if (state === "leaving") emit(target("dismiss"), "click");
  }
  if ((id === "image" || id === "document-frame") && state !== "loading")
    emit(root(), state === "rest" ? "load" : "error");
  if (id === "row" && ["armed", "leaving", "open"].includes(state)) {
    const x = state === "open" ? -112 : -310;
    await pointer([
      down,
      { type: "move", x: x / 2, y: 0, t: 100 },
      { type: "move", x, y: 0, t: 300 },
    ]);
    if (state !== "armed") {
      await pointer([{ type: "up", x, y: 0, t: 120 }]);
      await advance(1500);
    }
  }
  if (id === "sheet" && state === "rest" && root().dataset.state === "settling")
    await advance(1000);
  if (state === "dragging" || state === "settling" || (id === "sheet" && state === "minimized")) {
    const y = state === "minimized" ? 310 : -80;
    await pointer([down, { type: "move", x: -80, y, t: 200 }]);
    if (state !== "dragging") await pointer([{ type: "up", x: -80, y, t: 150 }]);
  }
  if (state === "sticky") {
    // The section has to stand in the host that scrolls, with room below it to scroll into.
    container.style.cssText += ";height:80px;overflow:auto";
    container.append(Object.assign(document.createElement("div"), { style: "height:300px" }));
    container.scrollTop +=
      root().getBoundingClientRect().top - container.getBoundingClientRect().top + 4;
    emit(container, "scroll");
  }
  if (id === "bar" && state === "minimized") {
    const page = document.createElement("main");
    page.className = "ui-page";
    page.style.height = "80px";
    page.append(Object.assign(document.createElement("div"), { style: "height:300px" }));
    container.append(page);
    page.scrollTop = 100;
    emit(page, "scroll");
  }
  if (id === "virtual-list") {
    const el = root();
    if (state === "pinned" && p.anchor === "start") {
      delete p.onStartReached;
      refresh();
    }
    el.scrollTop =
      state === "rest" ? 50 : state === "pinned" && p.anchor === "end" ? el.scrollHeight : 0;
    emit(el, "scroll");
  }
}
