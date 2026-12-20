// oxlint-disable-next-line import/no-unassigned-import -- exercise menu placement in the shipped style
import "../src/styles.css";
import { createFormatter } from "@keel-kit/copy";
import { createHarnessFakes } from "@keel-kit/ui-conformance";
import { SAMPLE_REGISTRY as registry } from "@keel-kit/ui-contracts/specimens";
import { createElement as h } from "react";
import { expect, it, vi } from "vitest";
import { createUi } from "../src/index.ts";
import { harnessThemes as themes, webHarness } from "../src/testing/harness.ts";

it("opens the same commands at the pointer or More and restores the invoker", async () => {
  const ui = createUi(registry);
  const fakes = createHarnessFakes();
  const run = vi.fn();
  const view = await webHarness({ registry, themes }).renderApp(
    h(ui.Menu, {
      label: { data: "Item actions" },
      surface: "item",
      items: [{ id: "open", label: { data: "Open item" }, run }],
      children: h(ui.Button, { label: { data: "Sample" } }),
    }),
    {
      ...fakes,
      form: "desktop",
      mode: "light",
      pointer: "fine",
      themeId: "paper",
      formatter: createFormatter("en", fakes.clock),
    },
  );
  const first = () => document.querySelector<HTMLElement>(".ui-command");
  try {
    const target = document.querySelector<HTMLButtonElement>(".ui-menu-body .ui-button");
    const more = document.querySelector<HTMLButtonElement>(".ui-menu-more");
    if (!target || !more) throw new Error("Missing menu controls");
    target.focus();
    const context = (shiftKey: boolean) =>
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: 120,
        clientY: 100,
        shiftKey,
      });
    expect(target.dispatchEvent(context(true))).toBe(true);
    expect(target.dispatchEvent(context(false))).toBe(false);
    await expect.poll(() => first()?.textContent).toBe("Open item");
    await expect.poll(() => first()?.getBoundingClientRect().top).toBeGreaterThan(0);
    first()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await expect.poll(() => first()).toBeNull();
    expect(document.activeElement).toBe(target);
    more.click();
    await expect.poll(() => first()?.textContent).toBe("Open item");
    first()?.click();
    await expect.poll(() => run.mock.calls.length).toBe(1);
    expect(document.activeElement).toBe(more);
    more.dispatchEvent(new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true }));
    await expect.poll(() => first()?.textContent).toBe("Open item");
  } finally {
    view.unmount();
  }
});

it("keeps a captured selection and gives the next click to the browser on request", async () => {
  const fakes = createHarnessFakes();
  const ui = createUi(registry);
  const control = await webHarness({ registry, themes }).renderApp(
    h(ui.Field, {
      label: { data: "Title" },
      value: "Sample text",
      onChange() {},
    }),
    {
      ...fakes,
      form: "phone",
      mode: "light",
      pointer: "coarse",
      themeId: "paper",
      formatter: createFormatter("en", fakes.clock),
    },
  );
  try {
    const field = document.querySelector<HTMLInputElement>("input.ui-field");
    if (!field) throw new Error("Missing field");
    field.focus();
    field.setSelectionRange(0, 6);
    const invoke = () =>
      field.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    const command = (name: string) =>
      document.querySelector<HTMLElement>('.ui-peek [data-part="' + name + '"]');
    expect(invoke()).toBe(false);
    await expect.poll(() => command("cut")?.textContent).toBe("Cut");
    command("native")?.click();
    await expect.poll(() => command("native")).toBeNull();
    expect(field.selectionEnd).toBe(6);
    expect(document.activeElement).toBe(field);
    expect(invoke()).toBe(true);
    expect(invoke()).toBe(false);
    await expect.poll(() => command("selectAll")?.textContent).toBe("Select all");
    command("selectAll")?.click();
    await expect.poll(() => field.selectionEnd).toBe(field.value.length);
  } finally {
    control.unmount();
  }
});
