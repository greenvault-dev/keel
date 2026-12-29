// oxlint-disable-next-line import/no-unassigned-import -- exercise menu placement in the shipped style
import "../src/styles.css";
import { createFormatter } from "@keel-kit/copy";
import { createHarnessFakes } from "@keel-kit/ui-conformance";
import type { MenuCommand } from "@keel-kit/ui-contracts";
import { SAMPLE_REGISTRY as registry } from "@keel-kit/ui-contracts/specimens";
import { createElement as h, useState } from "react";
import { expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { createUi } from "../src/index.ts";
import { harnessThemes as themes, webHarness } from "../src/testing/harness.ts";

const first = () => document.querySelector<HTMLElement>(".ui-command");
const context = (shiftKey: boolean) =>
  new MouseEvent("contextmenu", {
    bubbles: true,
    cancelable: true,
    clientX: 120,
    clientY: 100,
    shiftKey,
  });
const command = (name: string) =>
  document.querySelector<HTMLElement>('.ui-peek [data-part="' + name + '"]');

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

  try {
    const target = document.querySelector<HTMLButtonElement>(".ui-menu-body .ui-button");
    const more = document.querySelector<HTMLButtonElement>(".ui-menu-more");
    if (!target || !more) throw new Error("Missing menu controls");
    target.focus();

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

const ctx = (fakes: ReturnType<typeof createHarnessFakes>, form: "desktop" | "phone") => ({
  ...fakes,
  form,
  mode: "light" as const,
  pointer: "fine" as const,
  themeId: "paper",
  formatter: createFormatter("en", fakes.clock),
});
function Title() {
  const [value, change] = useState("Sample text");
  return h(createUi(registry).Field, {
    label: { data: "Title" },
    value,
    onInput: change,
    onChange: change,
  });
}

const shown = () =>
  Array.from(document.querySelectorAll(".ui-menu-more"), (at) => getComputedStyle(at).opacity);
it("shows the button of an earlier message after a tap, and leaves a long press to the browser", async () => {
  const ui = createUi(registry);
  const fakes = createHarnessFakes();
  const items = [{ id: "copy", label: { data: "Copy" }, copy: "x" }];
  const message = (text: string) =>
    h("div", { className: "ui-item", style: { position: "static" }, key: text }, [
      h(
        ui.Menu,
        {
          key: text,
          label: { data: "Actions" },
          surface: "item",
          more: "on-demand",
          layout: "block",
          items,
        },
        h("p", { id: text }, text),
      ),
    ]);
  const view = await webHarness({ registry, themes }).renderApp(
    h("div", {}, [message("one"), message("two")]),
    { ...ctx(fakes, "phone"), pointer: "coarse" },
  );
  try {
    await expect.poll(shown).toEqual(["0", "1"]);
    document.querySelector<HTMLElement>("#one")?.click();
    await expect.poll(shown).toEqual(["1", "1"]);
    const init = { bubbles: true, cancelable: true };
    const press = new PointerEvent("contextmenu", { ...init, pointerType: "touch" });
    expect(document.querySelector("#one")?.dispatchEvent(press)).toBe(true);
    document.body.dispatchEvent(new PointerEvent("pointerdown", init));
    await expect.poll(shown).toEqual(["0", "1"]);
  } finally {
    view.unmount();
  }
});

it("keeps a captured selection and gives the next click to the browser on request", async () => {
  const fakes = createHarnessFakes();
  const control = await webHarness({ registry, themes }).renderApp(h(Title), ctx(fakes, "phone"));
  try {
    const field = document.querySelector<HTMLInputElement>("input.ui-field");
    if (!field) throw new Error("Missing field");
    expect(document.querySelector(".ui-menu-more")).toBeNull();
    field.focus();
    field.setSelectionRange(0, 6);
    const invoke = () =>
      field.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));

    expect(invoke()).toBe(false);
    await expect.poll(() => command("cut")?.textContent).toContain("Cut");
    command("browserMenu")?.click();
    await expect.poll(() => command("browserMenu")).toBeNull();
    expect(field.selectionEnd).toBe(6);
    expect(document.activeElement).toBe(field);
    expect(invoke()).toBe(true);
    expect(invoke()).toBe(false);
    await expect.poll(() => command("selectAll")?.textContent).toContain("Select all");
    command("selectAll")?.click();
    await expect.poll(() => field.selectionEnd).toBe(field.value.length);
  } finally {
    control.unmount();
  }
});

it("opens from the keyboard beside the caret on the first command that works", async () => {
  const fakes = createHarnessFakes();
  const control = await webHarness({ registry, themes }).renderApp(h(Title), ctx(fakes, "desktop"));
  try {
    const field = document.querySelector<HTMLInputElement>("input.ui-field");
    if (!field) throw new Error("Missing field");
    field.focus();
    field.setSelectionRange(6, 6);
    await userEvent.keyboard("{Shift>}{F10}{/Shift}");
    // Nothing is selected, so Cut and Copy do not work. Whether Undo does is up to the browser.
    await expect
      .poll(() => document.activeElement)
      .toBe(document.querySelector('.ui-command[data-inactive="false"]'));
    expect(command("cut")?.dataset["inactive"]).toBe("true");
    const menu = document.querySelector(".ui-peek")?.getBoundingClientRect(),
      box = field.getBoundingClientRect();
    expect(menu?.top).toBeGreaterThanOrEqual(box.bottom);
    expect(menu?.left).toBeGreaterThan(box.left + 20);
    await userEvent.keyboard("{ArrowUp}");
    await expect.poll(() => document.activeElement).toBe(command("browserMenu"));
  } finally {
    control.unmount();
  }
});

it("lets the keyboard take back what a menu command changed", async () => {
  const fakes = createHarnessFakes();
  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  const control = await webHarness({ registry, themes }).renderApp(h(Title), ctx(fakes, "desktop"));
  try {
    const field = document.querySelector<HTMLInputElement>("input.ui-field");
    if (!field) throw new Error("Missing field");
    field.focus();
    field.setSelectionRange(0, 7);
    field.dispatchEvent(context(false));
    await expect.poll(() => command("cut")).not.toBeNull();
    command("cut")?.click();
    await expect.poll(() => field.value).toBe("text");
    expect(write).toHaveBeenCalledWith("Sample ");
    await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
    await expect.poll(() => field.value).toBe("Sample text");
  } finally {
    control.unmount();
    write.mockRestore();
  }
});

it("runs nothing when the button that opened the menu is let go", async () => {
  const fakes = createHarnessFakes();
  const run = vi.fn();
  const ui = createUi(registry);
  await page.viewport(390, 844);
  const control = await webHarness({ registry, themes }).renderApp(
    h(ui.Menu, {
      label: { data: "Item actions" },
      items: [{ id: "open", label: { data: "Open item" }, run }],
      children: h(ui.Button, { label: { data: "Sample" } }),
    }),
    ctx(fakes, "phone"),
  );
  try {
    document.querySelector(".ui-menu-body .ui-button")?.dispatchEvent(context(false));
    await expect.poll(() => command("open")).not.toBeNull();
    command("open")?.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 2 }));
    expect(run).not.toHaveBeenCalled();
    command("open")?.click();
    await expect.poll(() => run.mock.calls.length).toBe(1);
  } finally {
    control.unmount();
  }
});

it("closes on a press outside and lets the press through", async () => {
  const fakes = createHarnessFakes();
  const ui = createUi(registry);
  await page.viewport(1200, 800);
  const menu = (name: string) =>
    h(ui.Menu, {
      key: name,
      label: { data: name },
      trigger: { label: { data: name } },
      items: [{ id: name, label: { data: "In " + name }, run() {} }],
    });
  const control = await webHarness({ registry, themes }).renderApp(
    h(ui.Inline, { children: ["Report", "Mode"].map(menu) }),
    ctx(fakes, "desktop"),
  );
  try {
    await page.getByRole("button", { name: "Report" }).click();
    await expect.poll(() => first()?.textContent).toBe("In Report");
    // The browser itself presses, as the pointer does, without waiting for what lies above.
    await page.getByRole("button", { name: "Mode" }).click({ force: true });
    await expect.poll(() => first()?.textContent).toBe("In Mode");
  } finally {
    control.unmount();
  }
});

it("gives the policy every menu that names its surface", async () => {
  const fakes = createHarnessFakes();
  const ui = createUi(registry);
  const host = {
    ...ctx(fakes, "desktop"),
    menuPolicy: (surface: string, commands: readonly MenuCommand[]) =>
      surface === "mode" ? commands.filter(({ id }) => id !== "never") : commands,
  };
  const control = await webHarness({ registry, themes }).renderApp(
    h(ui.Menu, {
      label: { data: "Mode" },
      surface: "mode",
      trigger: { label: { data: "Ask first" } },
      value: "ask",
      items: [
        { id: "ask", label: { data: "Ask first" } },
        { id: "never", label: { data: "Never ask" } },
      ],
    }),
    host,
  );
  try {
    await userEvent.click(document.querySelector(".ui-menu-trigger")!);
    await expect
      .poll(() => Array.from(document.querySelectorAll(".ui-command"), (el) => el.textContent))
      .toEqual(["Ask first"]);
  } finally {
    control.unmount();
  }
});
