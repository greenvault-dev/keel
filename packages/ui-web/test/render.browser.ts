// oxlint-disable-next-line import/no-unassigned-import -- measure the shipped cascade
import "../src/styles.css";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { createFormatter } from "@keel-kit/copy";
import { createHarnessFakes, describeRendererConformance, TRACES } from "@keel-kit/ui-conformance";
import { SAMPLE_REGISTRY as registry } from "@keel-kit/ui-contracts/specimens";
import { memoryPreferenceStore } from "@keel-kit/ui-contracts/testing/preference-store";
import { act, createElement as h, useState } from "react";
import { expect, it } from "vitest";
import { page } from "vitest/browser";
import { createUi } from "../src/index.ts";
import { harnessThemes as themes, webHarness } from "../src/testing/harness.ts";

describeRendererConformance(() => webHarness({ themes, registry }), vitestApi, {
  themes: themes.themes,
  registry,
  formatter: createFormatter("en", createHarnessFakes().clock),
});

function phone() {
  const fakes = createHarnessFakes();
  return {
    ...fakes,
    form: "phone",
    mode: "light",
    pointer: "coarse",
    themeId: "paper",
    formatter: createFormatter("en", fakes.clock),
  } as const;
}

it("keeps the active draft focused until a send click completes", async () => {
  const context = phone();
  const view = await webHarness({ themes, registry }).render(
    "composer",
    {
      label: { data: "Draft" },
      value: "First tap",
      onChange() {},
      onSend() {},
      onFocusChange() {},
    },
    context,
  );
  try {
    const field = page.getByRole("textbox", { name: "Draft" });
    const button = page.getByRole("button", { name: "Send" });
    await field.click();
    expect(view.focused()).toBe("draft");
    await button.click();
    expect(view.focused()).toBe("draft");
    expect(view.events().filter((e) => e.name === "send")).toEqual([
      { name: "send", payload: "First tap" },
    ]);
    expect(view.events().some((e) => e.name === "focus-change" && e.payload === false)).toBe(false);

    // Reproduce a browser moving focus after pointerdown, before delivering the click.
    const element = button.element();
    element.dispatchEvent(new PointerEvent("pointerdown", { isPrimary: true, bubbles: true }));
    const draft = field.element();
    if (!(draft instanceof HTMLTextAreaElement)) throw new Error("Missing draft");
    draft.blur();
    element.dispatchEvent(new MouseEvent("click", { detail: 1, bubbles: true }));
    expect(view.focused()).toBe("draft");
  } finally {
    view.unmount();
  }
});

it("pins a scoped sheet to its own scrollport and leaves outside Escape alone", async () => {
  const ui = createUi(registry);
  const context = phone();
  let dismissed = 0;
  const scope = h(ui.UiProvider, {
    themes,
    form: "phone",
    scoped: true,
    preview: { still: true },
    preferences: memoryPreferenceStore(),
    children: [
      h("div", { key: "page", style: { height: 800 } }),
      h(ui.Sheet, {
        key: "sheet",
        title: { data: "Route" },
        kind: "modal",
        open: true,
        size: "medium",
        initialFocus: "content",
        onDismiss: () => {
          dismissed++;
        },
        children: null,
      }),
    ],
  });
  const view = await webHarness({ themes, registry }).renderApp(
    h("div", { style: { height: 400, overflow: "auto" } }, scope),
    context,
    { provider: false },
  );
  try {
    const sheet = page.getByRole("dialog", { name: "Route" }).element();
    expect(sheet.getAttribute("aria-modal")).toBe("false");
    expect(sheet.closest(".ui-scoped")?.querySelector(".ui-contents")?.hasAttribute("inert")).toBe(
      true,
    );
    const frame = sheet.closest(".ui-scoped")?.parentElement;
    if (!frame) throw new Error("Sheet escaped preview");
    frame.scrollTop = 90;
    expect(sheet.getBoundingClientRect().top - frame.getBoundingClientRect().top).toBe(200);
    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true });
    document.body.dispatchEvent(escape);
    expect(dismissed).toBe(0);
    sheet.dispatchEvent(escape);
    expect(dismissed).toBe(1);
  } finally {
    view.unmount();
  }
});

it("returns a retained row to rest after one full swipe action", async () => {
  const context = phone();
  const view = await webHarness({ themes, registry }).render(
    "row",
    { kind: "item", title: { data: "Note" }, offered: ["pin"] },
    context,
  );
  try {
    const face = page.getByRole("button", { name: "Note" }).element();
    const start = face.getBoundingClientRect().x;
    await view.pointer(TRACES.swipeCommit.map((sample) => ({ ...sample, x: -sample.x })));
    context.scheduler.advance(1000);
    expect(view.events().filter((event) => event.name === "action")).toEqual([
      { name: "action", payload: "pin" },
    ]);
    expect(face.getBoundingClientRect().x).toBe(start);
  } finally {
    view.unmount();
  }
});

it("keeps both frame edges current within each viewport notification", async () => {
  const context = phone();
  const style = document.documentElement.style;
  const frame = () => [
    style.getPropertyValue("--ui-viewport-top"),
    style.getPropertyValue("--ui-height"),
  ];
  const original = frame();
  const view = await webHarness({ themes, registry }).renderApp(null, context);
  try {
    act(() => {
      context.viewport.emit({ height: 400, offsetTop: 300, keyboard: 300 });
      expect(frame()).toEqual(["300px", "400px"]);
      context.viewport.emit({ offsetTop: 50, keyboard: 0 });
      expect(frame()).toEqual(["50px", "400px"]);
    });
  } finally {
    view.unmount();
  }
  expect(frame()).toEqual(original);
});

it.each([false, true])("opens a fit sheet with reduced motion set to %s", async (reducedMotion) => {
  const context = phone();
  context.prefs.set({ reducedMotion });
  const view = await webHarness({ themes, registry }).render(
    "sheet",
    {
      title: { data: "Notes" },
      kind: "modal",
      open: true,
      initialFocus: "content",
      children: null,
    },
    context,
  );
  try {
    const sheet = page.getByRole("dialog", { name: "Notes" }).element();
    // Portal styles can finish sizing the content before the first spring frame.
    if (!reducedMotion) {
      const padding = sheet.style.paddingTop;
      sheet.style.paddingTop = "80px";
      expect(sheet.getBoundingClientRect().top).toBe(window.innerHeight);
      sheet.style.paddingTop = padding;
    }
    const start = sheet.getBoundingClientRect().top;
    act(() => context.scheduler.advance(1000));
    const distance = start - sheet.getBoundingClientRect().top;
    if (reducedMotion) expect(distance).toBe(0);
    else expect(distance).toBeGreaterThan(0);
  } finally {
    view.unmount();
  }
});

it("keeps a scrolled sheet in place through a viewport update and closes it from its last button", async () => {
  const context = phone();
  const ui = createUi(registry);
  let closed = 0;
  const view = await webHarness({ themes, registry }).render(
    "sheet",
    {
      title: { data: "Options" },
      kind: "modal",
      open: true,
      initialFocus: "none",
      children: [
        h("div", { key: "options", style: { height: 2000 } }),
        h(ui.Button, { key: "done", label: { data: "Done" }, onPress: () => closed++ }),
      ],
    },
    context,
  );
  try {
    act(() => context.scheduler.advance(1000));
    const sheet = page
      .getByRole("dialog", { name: "Options" })
      .element()
      .querySelector('[data-part="body"]');
    if (!sheet) throw new Error("Missing sheet content");
    sheet.scrollTop = sheet.scrollHeight;
    const { scrollTop } = sheet;
    expect(scrollTop).toBeGreaterThan(0);
    act(() => context.viewport.emit({ offsetTop: 1 }));
    expect(sheet.scrollTop).toBe(scrollTop);
    await page.getByRole("button", { name: "Done" }).click();
    expect(closed).toBe(1);
  } finally {
    view.unmount();
  }
});

it("shows a menu without a button where it is mounted", async () => {
  const item = { id: "copy", label: { data: "Copy" }, hint: { data: "Keeps the original" } };
  const view = await webHarness({ themes, registry }).render(
    "menu",
    { label: { data: "Actions" }, items: [item], onSelect() {} },
    phone(),
  );
  try {
    const copy = page.getByRole("menuitem", { name: "Copy", exact: true });
    await expect.element(copy).toBeInViewport();
    await expect.element(copy).toHaveAccessibleDescription("Keeps the original");
  } finally {
    view.unmount();
  }
});

it("puts controls in a row under the draft and leaves a composer without them as it was", async () => {
  const base = { label: { data: "Draft" }, value: "Hi", onChange() {}, onSend() {}, onAttach() {} };
  for (const controls of [undefined, "Mode"]) {
    const view = await webHarness({ themes, registry }).render(
      "composer",
      { ...base, ...(controls && { controls }) },
      phone(),
    );
    try {
      const composer = page.getByRole("group", { name: "Draft" }).element();
      const draft = page.getByRole("textbox", { name: "Draft" }).element();
      const field = draft.getBoundingClientRect(),
        frame = composer.getBoundingClientRect();
      const send = page.getByRole("button", { name: "Send" }).element().getBoundingClientRect();
      expect(frame.right - send.right).toBeLessThan(10);
      if (controls) expect(send.top).toBeGreaterThanOrEqual(field.bottom);
      else {
        expect(Array.from(composer.children, (el) => el.getAttribute("data-part"))).toEqual([
          "attach",
          "draft",
          "send",
        ]);
        expect(send.left).toBeGreaterThanOrEqual(field.right);
      }
    } finally {
      view.unmount();
    }
  }
});

const ring = (el: Element) => getComputedStyle(el).outlineStyle;
it("draws the focus of the message field around the whole composer", async () => {
  // An app's own focus rule, as in its layer after the renderer's.
  const style = document.createElement("style");
  style.textContent = "@layer app { .ui-root :focus-visible { outline: 3px solid red } }";
  document.head.append(style);
  const base = { label: { data: "Draft" }, value: "Hi", onChange() {}, onSend() {} };
  try {
    for (const state of [undefined, "working", "deciding", "offline"] as const)
      for (const controls of [undefined, h("button", { type: "button" }, "Mode")]) {
        const props = { ...base, ...(state && { state }), ...(controls && { controls }) };
        const view = await webHarness({ themes, registry }).render("composer", props, phone());
        try {
          const composer = page.getByRole("group", { name: "Draft" }).element();
          const draft = page.getByRole("textbox", { name: "Draft" });
          expect(ring(composer)).toBe("none");
          await draft.click();
          expect([ring(composer), ring(draft.element())]).toEqual(["solid", "none"]);
          if (!controls) continue;
          const mode = page.getByRole("button", { name: "Mode" }).element();
          if (mode instanceof HTMLElement) act(() => mode.focus());
          expect(ring(composer)).toBe("none");
        } finally {
          view.unmount();
        }
      }
  } finally {
    style.remove();
  }
});

it("puts the filled answer of a decision last, on its own line where there is no room", async () => {
  const view = await webHarness({ themes, registry }).render(
    "decision",
    {
      title: { data: "Publish?" },
      options: [
        { id: "a", label: { data: "Einmal erlauben" }, role: "primary" },
        { id: "b", label: { data: "Ablehnen" }, role: "secondary" },
        { id: "c", label: { data: "In diesem Chat erlauben" }, role: "secondary" },
      ],
      onDecide() {},
    },
    phone(),
  );
  try {
    const decision = document.querySelector<HTMLElement>(".ui-decision");
    if (!decision) throw Error("Missing decision");
    const lines = () => {
      const tops = Array.from(decision.querySelectorAll("button"), (b) => b.offsetTop);
      return tops.map((top) => [...new Set(tops)].indexOf(top));
    };
    // Fonts differ between systems, so the widths come from the buttons themselves.
    decision.style.width = "max-content";
    expect(Array.from(decision.querySelectorAll("button"), (b) => b.innerText)).toEqual([
      "Ablehnen",
      "In diesem Chat erlauben",
      "Einmal erlauben",
    ]);
    expect(lines()).toEqual([0, 0, 0]);
    decision.style.width = decision.getBoundingClientRect().width - 20 + "px";
    expect(lines()).toEqual([0, 0, 1]);
  } finally {
    view.unmount();
  }
});

it("stays at the end when a row shrinks before the list does, and lets the person leave", async () => {
  const ui = createUi(registry);
  let list: HTMLElement | undefined;
  let append: (() => void) | undefined;
  function App() {
    const [count, set] = useState(20);
    append = () => set((n) => n + 1);
    return h(
      "div",
      { style: { height: 200, display: "flex", flexDirection: "column" } },
      h(ui.VirtualList<string>, {
        items: Array.from({ length: count }, (_, i) => "row" + i),
        itemKey: (row) => row,
        renderItem: (row) => h("div", { id: row, style: { height: 60 } }),
        estimateSize: 60,
        label: { data: "Messages" },
        anchor: "end",
        host: "self",
      }),
    );
  }
  const view = await webHarness({ themes, registry }).renderApp(h(App), phone());
  const gap = () => (list ? list.scrollHeight - list.clientHeight - list.scrollTop : Number.NaN);
  try {
    list = document.querySelector<HTMLElement>(".ui-virtual-list") ?? undefined;
    await expect.poll(() => list?.querySelector("#row19")).toBeTruthy();
    await expect.poll(gap).toBe(0);
    if (!list) throw Error("Missing list");
    const last = list.querySelector<HTMLElement>("#row19");
    if (!last?.parentElement) throw Error("Missing last row");
    // On a slow device the scroll event of the list's own correction arrives before React has drawn the new height.
    const early = new Promise<void>((done) => {
      const observer = new ResizeObserver(() => {
        if (last.offsetHeight === 60) return;
        observer.disconnect();
        list?.dispatchEvent(new Event("scroll"));
        done();
      });
      if (last.parentElement) observer.observe(last.parentElement);
    });
    last.style.height = "34px";
    await early;
    act(() => append?.());
    const spacer = list.querySelector<HTMLElement>(".ui-spacer");
    await expect.poll(() => spacer?.style.height).toBe(19 * 60 + 34 + 60 + "px");
    await expect.poll(gap).toBe(0);

    // A message field below that is shorter for a moment makes the list higher and moves it up a line.
    list.style.flex = "none";
    list.style.height = "222px";
    expect(gap()).toBe(0);
    list.style.removeProperty("height");
    list.style.removeProperty("flex");
    await expect.poll(gap).toBe(0);

    const top = list.scrollTop - 30;
    list.dispatchEvent(new WheelEvent("wheel", { deltaY: -30, bubbles: true }));
    list.scrollTop = top;
    await new Promise(requestAnimationFrame);
    act(() => append?.());
    await expect.poll(gap).toBeGreaterThan(60);
    expect(list.scrollTop).toBe(top);
  } finally {
    view.unmount();
  }
});
