// oxlint-disable-next-line import/no-unassigned-import -- measure the shipped cascade
import "../src/styles.css";
import { createFormatter } from "@keel-kit/copy";
import { createHarnessFakes } from "@keel-kit/ui-conformance";
import { SAMPLE_REGISTRY as registry } from "@keel-kit/ui-contracts/specimens";
import { createElement as h, type ReactNode, useState } from "react";
import { flushSync } from "react-dom";
import { beforeEach, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { createUi } from "../src/index.ts";
import { harnessThemes as themes, webHarness } from "../src/testing/harness.ts";

const ui = createUi(registry);
const data = (text: string) => ({ data: text });
const focused = () =>
  document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent;
const box = (selector: string) => {
  const element = document.querySelector(selector);
  if (!element) throw new Error("Missing " + selector);
  return element.getBoundingClientRect();
};
async function mount(
  App: () => ReactNode,
  form: "desktop" | "phone" = "desktop",
  fakes = createHarnessFakes(),
) {
  return webHarness({ registry, themes }).renderApp(h(App), {
    ...fakes,
    form,
    mode: "light",
    pointer: form === "phone" ? "coarse" : "fine",
    themeId: "paper",
    formatter: createFormatter("en", fakes.clock),
  });
}
beforeEach(() => page.viewport(1200, 800));

function Panes() {
  const [step, go] = useState<"closed" | "card" | "dialog">("closed"),
    [saved, save] = useState(false);
  const [attach, anchor] = ui.useAnchor();
  return h("div", {
    children: [
      h(ui.Button, { key: "first", label: data("New task") }),
      h(
        "section",
        { key: "pane", "aria-label": "Report", "data-ui": "page" },
        // Accepting takes the row away that the question was about.
        step !== "dialog" &&
          h(
            "span",
            { ref: attach },
            h(ui.Button, { label: data("Change"), onPress: () => go("card") }),
          ),
        h(ui.Button, { label: data("Save"), disabled: saved, onPress: () => save(true) }),
        h(ui.Popover, {
          label: data("Suggestion"),
          anchor,
          open: step === "card",
          onDismiss: () => go("closed"),
          children: h(ui.Button, { label: data("Accept"), onPress: () => go("dialog") }),
        }),
        h(ui.Sheet, {
          kind: "modal",
          title: data("It does not fit"),
          open: step === "dialog",
          initialFocus: "first",
          onDismiss: () => go("closed"),
          children: h(ui.Button, { label: data("Keep") }),
        }),
      ),
    ],
  });
}
it("keeps the focus in the part where a control went away or turned off", async () => {
  const view = await mount(Panes);
  try {
    page.getByRole("button", { name: "Save" }).element().focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByRole("button", { name: "Save" })).toBeDisabled();
    expect(focused()).toBe("Save");

    page.getByRole("button", { name: "Change" }).element().focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByRole("button", { name: "Accept" })).toBeVisible();
    page.getByRole("button", { name: "Accept" }).element().focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByRole("dialog", { name: "It does not fit" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect
      .poll(() => document.activeElement?.closest("section")?.getAttribute("aria-label"))
      .toBe("Report");
  } finally {
    view.unmount();
  }
});

function Writing() {
  const [open, set] = useState(false);
  const [attach, anchor] = ui.useAnchor();
  return h("div", {
    children: [
      h("textarea", { key: "text", ref: attach, onClick: () => set(true) }),
      h(ui.Popover, {
        key: "card",
        label: data("Comment"),
        anchor,
        open,
        initialFocus: "none",
        onDismiss: () => set(false),
        children: h(ui.Button, { label: data("Delete") }),
      }),
    ],
  });
}
it("leaves the keys to a text while a card stands beside it, until Tab", async () => {
  const view = await mount(Writing);
  try {
    const text = document.querySelector("textarea")!,
      card = page.getByRole("dialog", { name: "Comment" });
    await userEvent.click(text);
    await expect.element(card).toBeVisible();
    await userEvent.keyboard("new drain");
    expect(text.value).toBe("new drain");
    await userEvent.keyboard("{Escape}");
    await expect.element(card).not.toBeInTheDocument();
    expect(document.activeElement).toBe(text);
    await userEvent.click(text);
    await expect.element(card).toBeVisible();
    // A table in the text goes to its next cell.
    text.addEventListener("keydown", (e) => e.preventDefault(), { once: true });
    await userEvent.keyboard("{Tab}");
    expect(document.activeElement).toBe(text);
    await userEvent.keyboard("{Tab}");
    expect(focused()).toBe("Delete");
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => document.activeElement).toBe(text);
  } finally {
    view.unmount();
  }
});

function Reading() {
  const [notices, set] = useState(["Not saved.", "A sentence no longer fits."]),
    [list, show] = useState(false);
  return h(ui.Page, {
    paper: true,
    title: data("Report"),
    children: [
      h(ui.Button, { key: "open", label: data("Comments"), onPress: () => show(true) }),
      ...notices.map((message) =>
        h(ui.Notice, {
          key: message,
          placement: "page",
          tone: "warning",
          message: data(message),
          dismissible: true,
          onDismiss: () => set((all) => all.filter((text) => text !== message)),
        }),
      ),
      h(ui.Sheet, {
        key: "list",
        kind: "modal",
        placement: "side",
        title: data("Comments"),
        open: list,
        initialFocus: "first",
        onDismiss: () => show(false),
        children: h(ui.Text, { text: data("One comment") }),
      }),
    ],
  });
}
it("puts a list and its notices beside the content of a page, not over it", async () => {
  const view = await mount(Reading);
  try {
    const top = page.getByRole("button", { name: "Comments" }).element().getBoundingClientRect();
    const frame = box(".ui-page-frame"),
      notices = box(".ui-page-notices");
    expect(notices.bottom).toBeLessThanOrEqual(frame.bottom);
    expect(notices.height).toBeLessThanOrEqual(frame.height / 3 + 1);

    page.getByRole("button", { name: "Comments" }).element().focus();
    await userEvent.keyboard("{Enter}");
    // Beside the text it is a part of the page and no dialog, so the Tab key comes and goes.
    await expect.element(page.getByRole("region", { name: "Comments" })).toBeVisible();
    await expect.poll(() => document.activeElement?.className).toBe("ui-sheet");
    await userEvent.keyboard("{Tab}");
    expect(focused()).toBe("Close");
    // One of the two notices shows, so there is one button between the list and the page.
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
    expect(focused()).toBe("Dismiss");
    page.getByRole("button", { name: "Close" }).element().focus();
    await userEvent.keyboard("{Tab}");
    expect(focused()).not.toBe("Close");
    page.getByRole("button", { name: "Close" }).element().focus();
    const sheet = box(".ui-sheet:not([hidden])");
    expect(sheet.width).toBeCloseTo(320, 0);
    expect(box(".ui-page").right).toBeLessThanOrEqual(sheet.left + 1);
    expect(document.querySelector(".ui-scrim:not([hidden])")).toBeNull();

    // Without room for both the list lies over the end of the page, which keeps its width.
    await page.viewport(700, 800);
    await expect.poll(() => box(".ui-page").width).toBeGreaterThan(600);
    expect(box(".ui-sheet:not([hidden])").right).toBeLessThanOrEqual(700);
    await expect.element(page.getByRole("dialog", { name: "Comments" })).toBeVisible();
    await userEvent.keyboard("{Tab}");
    expect(focused()).toBe("Close");
    await userEvent.keyboard("{Escape}");
    await expect.poll(focused).toBe("Comments");

    const close = page.getByRole("button", { name: "Dismiss" });
    close.element().focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("Not saved.")).toBeVisible();
    close.element().focus();
    await userEvent.keyboard("{Enter}");
    await expect.poll(focused).toBe("Comments");
    expect(
      page.getByRole("button", { name: "Comments" }).element().getBoundingClientRect().top,
    ).toBe(top.top);
  } finally {
    view.unmount();
  }
});

function Asking() {
  const [lines, open] = useState(0),
    notices = ui.useNotices();
  return h(ui.Page, {
    title: data("Report"),
    children: [
      h(ui.Bar, { key: "bar", edge: "top", title: data("Night shift") }),
      h(ui.Button, {
        key: "say",
        label: data("Resolve"),
        onPress: () => void notices.show({ tone: "info", message: data("Comment resolved") }),
      }),
      ...[1, 80].map((n) =>
        h(ui.Button, { key: n, label: data("Show " + n), onPress: () => open(n) }),
      ),
      h(ui.Sheet, {
        key: "sheet",
        kind: "modal",
        title: data("Comments"),
        open: lines > 0,
        size: lines > 1 ? "large" : "fit",
        initialFocus: "content",
        onDismiss: () => open(0),
        children: Array.from({ length: lines }, (_, n) =>
          h(ui.Text, { key: n, text: data("Line " + n) }),
        ),
      }),
    ],
  });
}
it("keeps a toast at the bottom of a phone, on top of a sheet or until it has gone", async () => {
  await page.viewport(390, 844);
  const fakes = createHarnessFakes(),
    /** Where the toast is once every sheet has come to rest. Nothing while it waits. */
    toast = () => {
      flushSync(() => fakes.scheduler.advance(1000));
      const at = document.querySelector('.ui-notice[data-placement="toast"]');
      if (!at) throw new Error("The toast has gone");
      return getComputedStyle(at).visibility === "hidden" ? undefined : at.getBoundingClientRect();
    };
  const view = await mount(Asking, "phone", fakes);
  try {
    await page.getByRole("button", { name: "Resolve" }).click();
    await expect.poll(() => toast()?.bottom).toBeGreaterThan(780);
    const bottom = toast()?.bottom ?? 0;

    await page.getByRole("button", { name: "Show 1", exact: true }).click();
    await expect.poll(() => toast()?.bottom).toBeLessThan(bottom);
    expect(toast()?.bottom).toBeLessThanOrEqual(box(".ui-sheet").top);
    expect(toast()?.top).toBeGreaterThan(422);
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => toast()?.bottom).toBeCloseTo(bottom, 0);

    // A high sheet leaves it no room, and the top belongs to the title and the menu.
    await page.getByRole("button", { name: "Show 80", exact: true }).click();
    await expect.poll(toast).toBeUndefined();
    // Its time stands still until somebody can read it.
    await fakes.clock.advance(60_000);
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => toast()?.bottom).toBeCloseTo(bottom, 0);
  } finally {
    view.unmount();
  }
});

const items = [
  { id: "undo", label: data("Undo"), shortcut: "mod+z" },
  { id: "rename", label: data("Rename") },
];
const Rows = () =>
  h(ui.Menu, {
    label: data("Task actions"),
    more: "on-demand",
    items,
    children: h(ui.Button, { label: data("Output audit") }),
  });
it("goes from a row to its menu button and back with the arrow keys", async () => {
  const view = await mount(Rows);
  try {
    const row = page.getByRole("button", { name: "Output audit" });
    row.element().focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(focused()).toBe("Task actions");
    await userEvent.keyboard("{ArrowLeft}");
    expect(focused()).toBe("Output audit");
  } finally {
    view.unmount();
  }
});
it("opens a menu on a phone as a sheet with its title and without shortcuts", async () => {
  await page.viewport(390, 844);
  const view = await mount(
    () => h(ui.Menu, { label: data("Mode"), trigger: { label: data("Auto") }, items }),
    "phone",
  );
  try {
    await page.getByRole("button", { name: "Auto" }).click();
    await expect.element(page.getByRole("dialog", { name: "Mode" })).toBeVisible();
    await expect.element(page.getByRole("menuitem", { name: "Undo" })).toBeVisible();
    expect(document.querySelector(".ui-command-keys")).toBeNull();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => document.querySelector(".ui-command")).toBeNull();
    await expect.poll(focused).toBe("Auto");
  } finally {
    view.unmount();
  }
});
