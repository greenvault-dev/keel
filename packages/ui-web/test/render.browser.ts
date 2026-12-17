// oxlint-disable-next-line import/no-unassigned-import -- measure the shipped cascade
import "../src/styles.css";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { createFormatter } from "@keel-kit/copy";
import { createHarnessFakes, describeRendererConformance } from "@keel-kit/ui-conformance";
import { SAMPLE_REGISTRY as registry } from "@keel-kit/ui-contracts/specimens";
import { memoryPreferenceStore } from "@keel-kit/ui-contracts/testing/preference-store";
import { createElement as h } from "react";
import { expect, it } from "vitest";
import { page } from "vitest/browser";
import { createUi } from "../src/index.ts";
import { harnessThemes as themes, webHarness } from "../src/testing/harness.ts";

describeRendererConformance(() => webHarness({ themes, registry }), vitestApi, {
  themes: themes.themes,
  registry,
  formatter: createFormatter("en", createHarnessFakes().clock),
});

it("keeps the active draft focused until a send click completes", async () => {
  const fakes = createHarnessFakes();
  const view = await webHarness({ themes, registry }).render(
    "composer",
    {
      label: { data: "Draft" },
      value: "First tap",
      onChange() {},
      onSend() {},
      onFocusChange() {},
    },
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
  const fakes = createHarnessFakes();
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
    {
      ...fakes,
      form: "phone",
      mode: "light",
      pointer: "coarse",
      themeId: "paper",
      formatter: createFormatter("en", fakes.clock),
    },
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
