// oxlint-disable-next-line import/no-unassigned-import -- measure the shipped cascade
import "../src/styles.css";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { createFormatter } from "@keel-kit/copy";
import { createHarnessFakes, describeRendererConformance, TRACES } from "@keel-kit/ui-conformance";
import { SAMPLE_REGISTRY as registry } from "@keel-kit/ui-contracts/specimens";
import { memoryPreferenceStore } from "@keel-kit/ui-contracts/testing/preference-store";
import { act, createElement as h } from "react";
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

it("moves the answers of a decision to the next line together", async () => {
  const view = await webHarness({ themes, registry }).render(
    "decision",
    {
      title: { data: "Publish?" },
      options: [
        { id: "a", label: { data: "Details" }, role: "secondary", expanded: false },
        { id: "b", label: { data: "Einmal erlauben" }, role: "primary" },
        { id: "c", label: { data: "Ablehnen" }, role: "danger" },
        { id: "d", label: { data: "Abbrechen" }, role: "secondary" },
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
    decision.style.width = "340px";
    expect(lines()).toEqual([0, 1, 1, 1]);
    decision.style.width = "480px";
    expect(lines()).toEqual([0, 0, 0, 0]);
  } finally {
    view.unmount();
  }
});
