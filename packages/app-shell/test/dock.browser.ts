// oxlint-disable-next-line import/no-unassigned-import -- exercise the installed renderer styles
import "@keel-kit/ui-web/styles.css";
import { createFormatter, msg } from "@keel-kit/copy";
import { createKeyboardSlot } from "@keel-kit/device";
import { memoryFormSource } from "@keel-kit/device/testing/form-source";
import { createHarnessFakes } from "@keel-kit/ui-conformance";
import { SAMPLE_REGISTRY as registry } from "@keel-kit/ui-contracts/specimens";
import { memoryPreferenceStore } from "@keel-kit/ui-contracts/testing/preference-store";
import { createUi } from "@keel-kit/ui-web";
import { harnessThemes, webHarness } from "@keel-kit/ui-web/testing/harness";
import { createElement as h, useEffect, useState } from "react";
import { expect, it } from "vitest";
import { page as browser } from "vitest/browser";
import { type ChatDock, defineApp, shellCopy } from "../src/index.ts";
import { createShell } from "../src/react.ts";
import { memoryNavigator } from "../src/testing/navigator.ts";

// It stands at the side of the page, so it changes its place when the panes do.
const divider = () => document.querySelector<HTMLElement>(".ui-dock > .ui-sash");
const width = () => Number(divider()?.getAttribute("aria-valuenow"));
const drawer = () => document.querySelector('.ui-drawer[role="dialog"]');

it("keeps the composer mounted through a form change and returns focus after dismissal", async () => {
  // Wide enough for the opening width of either pane.
  await browser.viewport(1400, 800);
  const ui = createUi(registry),
    title = msg(shellCopy, "settings"),
    label = msg(shellCopy, "chat");
  const form = memoryFormSource("phone"),
    fakes = createHarnessFakes(),
    navigator = memoryNavigator();
  const app = defineApp({
    id: "reader",
    home: "home",
    history: "pages",
    chat: { title: label, placement: { phone: "dock", desktop: "dock" } },
    domains: [
      {
        id: "core",
        group: { id: "main", title, order: 1 },
        pages: [{ id: "home", path: "/", title, nav: true, order: 1 }],
        components: { home: () => null },
      },
    ],
  });
  const shell = createShell({
    app,
    ui,
    form,
    navigator,
    storage: null,
    slot: createKeyboardSlot(fakes.viewport, { defaultHeight: 0 }),
  });
  let dock: ChatDock | undefined;
  function Chat() {
    const control = shell.useChatDock();
    const [value, set] = useState("");
    useEffect(() => {
      dock = control;
      return control.attach({
        focus(text) {
          if (text) set(text);
        },
      });
    }, [control]);
    return h(ui.Composer, { label, value, onChange: set, onSend() {} });
  }
  let early: unknown;
  let swap: (() => void) | undefined;
  // The shell's own provider props connect Back to what the renderer opens.
  function Root() {
    return h(ui.UiProvider, {
      ...fakes,
      ...shell.useProviderProps(),
      themes: harnessThemes,
      preferences: memoryPreferenceStore(),
      children: h(First),
    });
  }
  function First() {
    const d = shell.useChatDock();
    early ??= d.open();
    const [reversed, setReversed] = useState(false);
    swap = () => setReversed((v) => !v);
    return h(shell.AppShell, {
      chat: h(Chat),
      panelSide: "left",
      panelContent: reversed ? "page" : "dock",
    });
  }
  const spec = await webHarness({ registry, themes: harnessThemes }).renderApp(
    h(Root),
    {
      ...fakes,
      form: "phone",
      mode: "light",
      pointer: "coarse",
      themeId: "paper",
      formatter: createFormatter("en", fakes.clock),
    },
    { namespaces: [shellCopy], provider: false },
  );
  try {
    expect(early).toMatchObject({ ok: false, error: { kind: "not_mounted" } });
    const button = document.querySelector<HTMLButtonElement>(".ui-bar button:last-child");
    if (!button) throw new Error("Missing dock button");
    button.focus();
    button.click();
    await expect
      .poll(() => document.querySelector(".ui-workspace")?.hasAttribute("inert"))
      .toBe(true);
    const field = document.querySelector("textarea");
    dock?.focusComposer("draft");
    await expect.poll(() => field?.value).toBe("draft");
    form.set("desktop");
    await expect
      .poll(() => document.querySelector(".ui-shell")?.getAttribute("data-dock"))
      .toBe("panel");
    expect(document.querySelector("textarea")).toBe(field);
    expect(field?.value).toBe("draft");
    const page = document.querySelector<HTMLElement>(".ui-main");
    const conversation = document.querySelector<HTMLElement>(".ui-dock");
    if (!page || !conversation) throw new Error("Missing panel");
    expect(conversation.getBoundingClientRect().right).toBeLessThanOrEqual(
      page.getBoundingClientRect().left,
    );
    expect(divider()?.getAttribute("aria-label")).toBe("Resize panes");
    const previous = width();
    divider()?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    await expect.poll(width).toBe(previous + 16);
    swap?.();
    await expect
      .poll(() => conversation.getBoundingClientRect().left - page.getBoundingClientRect().right)
      .toBeGreaterThanOrEqual(0);
    // A page opens wider than a conversation, and neither takes over the other's width.
    expect(width()).toBe(540);
    expect(document.querySelector("textarea")).toBe(field);
    expect(document.querySelector(".ui-main")).toBe(page);
    expect(field?.value).toBe("draft");
    swap?.();
    await expect
      .poll(() => conversation.getBoundingClientRect().right - page.getBoundingClientRect().left)
      .toBeLessThanOrEqual(0);
    expect(width()).toBe(previous + 16);
    form.set("phone");
    await expect
      .poll(() => document.querySelector(".ui-shell")?.getAttribute("data-dock"))
      .toBe("sheet");
    navigator.back("home");
    await expect
      .poll(() => document.querySelector(".ui-shell")?.getAttribute("data-dock"))
      .toBe("hidden");
    // The header moved to the other pane and back. Use its current trigger.
    const trigger = document.querySelector<HTMLButtonElement>(".ui-bar button:last-child");
    if (!trigger) throw new Error("Missing dock button after swapping panes");
    trigger.focus();
    trigger.click();
    await expect
      .poll(() => document.querySelector(".ui-shell")?.getAttribute("data-dock"))
      .toBe("sheet");
    navigator.back("home");
    await expect.poll(() => document.activeElement === trigger).toBe(true);
    const menu = document.querySelector<HTMLButtonElement>(".ui-bar button:first-child");
    menu?.click();

    await expect
      .poll(() => drawer()?.querySelector("header button")?.getAttribute("aria-label"))
      .toBe("Close");
    navigator.back("home");
    await expect.poll(drawer).toBeNull();
  } finally {
    spec.unmount();
  }
});
