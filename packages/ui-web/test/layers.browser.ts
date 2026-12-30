// oxlint-disable-next-line import/no-unassigned-import -- measure the shipped cascade
import "../src/styles.css";
import { createFormatter } from "@keel-kit/copy";
import { createHarnessFakes } from "@keel-kit/ui-conformance";
import { type Layer, READING_KEY_ATTRIBUTE } from "@keel-kit/ui-contracts";
import { SAMPLE_REGISTRY as registry } from "@keel-kit/ui-contracts/specimens";
import { memoryPreferenceStore } from "@keel-kit/ui-contracts/testing/preference-store";
import { createElement as h, type ReactNode, useState } from "react";
import { beforeEach, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { createUi } from "../src/index.ts";
import { harnessThemes as themes, webHarness } from "../src/testing/harness.ts";

const ui = createUi(registry);
const data = (text: string) => ({ data: text });
const button = (text: string, onPress: () => void = () => {}) =>
  h(ui.Button, { key: text, label: data(text), onPress });
const focused = () => document.activeElement?.textContent;

/** An app with a real back stack beside it, on a wide screen. */
async function mount(App: () => ReactNode) {
  const fakes = createHarnessFakes(),
    open: Layer[] = [];
  const view = await webHarness({ themes, registry }).renderApp(
    h(ui.UiProvider, {
      ...fakes,
      form: "desktop",
      themes,
      preferences: memoryPreferenceStore(),
      layers: {
        register(layer) {
          open.push(layer);
          return () => {
            open.splice(open.indexOf(layer), 1);
          };
        },
        dismiss: () => false,
      },
      children: h(App),
    }),
    {
      ...fakes,
      form: "desktop",
      mode: "light",
      pointer: "fine",
      themeId: "paper",
      formatter: createFormatter("en", fakes.clock),
    },
    { provider: false },
  );
  return { open, unmount: () => view.unmount() };
}
beforeEach(() => page.viewport(1200, 800));

function History() {
  const [step, go] = useState<"closed" | "first" | "second">("closed"),
    [gone, remove] = useState(false);
  return h(ui.Stack, {
    children: [
      button("Other row"),
      !gone && button("Open", () => go("first")),
      h(ui.Sheet, {
        key: "sheet",
        kind: "modal",
        title: data(step === "second" ? "Restore" : "History"),
        open: step !== "closed",
        initialFocus: "first",
        onDismiss: () => go("closed"),
        actions: [button("Cancel", () => go("closed")), button("Remove row", () => remove(true))],
        children: step === "second" ? button("Replace") : button("Go on", () => go("second")),
      }),
    ],
  });
}
it("opens a centred dialog, keeps focus in it and returns focus even when the opener is gone", async () => {
  const view = await mount(History);
  try {
    // The mouse: WebKit leaves the pressed button unfocused.
    await page.getByRole("button", { name: "Open" }).click();
    const dialog = page.getByRole("dialog", { name: "History" });
    await expect.element(dialog).toBeVisible();
    const box = dialog.element().getBoundingClientRect();
    expect(document.querySelector<HTMLElement>(".ui-sheet:not([hidden])")?.offsetWidth).toBe(480);
    expect(Math.abs(box.left + box.right - innerWidth)).toBeLessThanOrEqual(1);
    const tops = ["Cancel", "Remove row"].map(
      (name) => page.getByRole("button", { name }).element().getBoundingClientRect().top,
    );
    expect(tops[0]).toBeCloseTo(Number(tops[1]), 0);
    expect(view.open.map((layer) => layer.kind)).toEqual(["sheet"]);

    expect(focused()).toBe("Go on");
    await userEvent.keyboard("{Enter}");
    await expect.poll(focused).toBe("Replace");
    await userEvent.keyboard("{Escape}");
    await expect.poll(focused).toBe("Open");
    expect(view.open).toEqual([]);

    await userEvent.keyboard("{Enter}");
    await page.getByRole("button", { name: "Remove row" }).click();
    await page.getByRole("button", { name: "Close" }).click();
    await expect.poll(focused).toBe("Other row");
  } finally {
    view.unmount();
  }
});

function Layers() {
  const [open, show] = useState<string>();
  const [attach, anchor] = ui.useAnchor();
  const close = () => show(undefined);
  return h(ui.Stack, {
    children: [
      button("Tasks", () => show("drawer")),
      h(
        "span",
        { key: "at", ref: attach },
        button("Sort", () => show("popover")),
      ),
      h(ui.Menu, {
        key: "menu",
        label: data("Actions"),
        trigger: { label: data("Menu") },
        items: [{ id: "copy", label: data("Copy") }],
      }),
      h(ui.Drawer, {
        key: "drawer",
        label: data("Tasks"),
        open: open === "drawer" || open === "sheet",
        onDismiss: close,
        children: button("First task", () => show("sheet")),
      }),
      h(ui.Sheet, {
        key: "sheet",
        kind: "modal",
        title: data("Rename"),
        open: open === "sheet",
        initialFocus: "first",
        dismissible: false,
        onDismiss: close,
        children: button("Save", () => show("drawer")),
      }),
      h(ui.Popover, {
        key: "popover",
        label: data("Sort by"),
        anchor,
        open: open === "popover",
        onDismiss: close,
        children: button("Name"),
      }),
    ],
  });
}
it("registers each open layer once and stacks a drawer with the sheets", async () => {
  const view = await mount(Layers);
  const kinds = () => view.open.map((layer) => layer.kind + (layer.dismissible ? "" : " held"));
  try {
    page.getByRole("button", { name: "Tasks" }).element().focus();
    await userEvent.keyboard("{Enter}");
    await expect.poll(focused).toBe("First task");
    expect(kinds()).toEqual(["drawer"]);
    await userEvent.keyboard("{Enter}");
    await expect.poll(focused).toBe("Save");
    expect(kinds()).toEqual(["drawer", "sheet held"]);
    await userEvent.keyboard("{Escape}");
    expect(focused()).toBe("Save");
    await userEvent.keyboard("{Enter}");
    // Back in the layer below, on the control that opened the one above.
    await expect.poll(focused).toBe("First task");
    await userEvent.keyboard("{Escape}");
    await expect.poll(focused).toBe("Tasks");
    expect(kinds()).toEqual([]);

    await page.getByRole("button", { name: "Sort" }).click();
    await expect.poll(kinds).toEqual(["popover"]);
    await expect.poll(focused).toBe("Name");
    await userEvent.keyboard("{Escape}");
    await expect.poll(focused).toBe("Sort");
    await userEvent.keyboard("{Tab}{Enter}");
    await expect.poll(kinds).toEqual(["menu"]);
    await userEvent.keyboard("{Escape}");
    await expect.poll(kinds).toEqual([]);
  } finally {
    view.unmount();
  }
});

/** The entrance has ended, however slowly the machine draws it. */
const entered = (e: Element) => Promise.all(e.getAnimations().map((a) => a.finished));
function Scrolled() {
  const [attach, anchor] = ui.useAnchor();
  return h(
    "div",
    { "data-scroller": true, style: { height: 200, overflow: "auto" } },
    h(
      "div",
      { style: { height: 900, paddingTop: 150 } },
      h("span", { ref: attach }, "Words"),
      h(ui.Popover, {
        label: data("Change"),
        anchor,
        open: true,
        onDismiss() {},
        children: button("Accept"),
      }),
    ),
  );
}
it("moves a card with the text it stands beside, and keeps it in view when that text is gone", async () => {
  const view = await mount(Scrolled);
  try {
    await page.viewport(800, 330);
    const card = page.getByRole("dialog", { name: "Change" }).element();
    await expect.poll(focused).toBe("Accept");
    const top = () => Math.round(card.getBoundingClientRect().top);
    await entered(card);
    const before = top();
    const scroller = document.querySelector("[data-scroller]");
    if (!scroller) throw Error("Missing scroller");
    scroller.scrollTop = 60;
    await expect.poll(top).toBe(before - 60);
    scroller.scrollTop = 400;
    await expect.poll(top).toBe(8);
    await expect.element(page.getByRole("button", { name: "Accept" })).toBeVisible();
    expect(focused()).toBe("Accept");
    scroller.scrollTop = 0;
    await expect.poll(top).toBe(before);
  } finally {
    view.unmount();
  }
});

function CardAtTheEdge() {
  const [attach, anchor] = ui.useAnchor();
  return h(
    "div",
    { style: { display: "flex", height: 300 } },
    h(
      "div",
      { "data-pane": true, style: { width: 420 } },
      h(ui.Page, {
        title: data("Report"),
        children: [
          h("p", { key: "text", style: { textAlign: "end" } }, h("span", { ref: attach }, "395")),
          h(ui.Popover, {
            key: "card",
            label: data("Change"),
            anchor,
            open: true,
            onDismiss() {},
            children: h(ui.Text, { text: data("A sentence that is much wider than the number") }),
          }),
        ],
      }),
    ),
    h("div", { style: { flex: 1 } }, "Chat"),
  );
}
function Card() {
  const [, anchor] = ui.useAnchor();
  const [open, set] = useState(false);
  return h(ui.Bar, {
    edge: "top",
    title: data("Check team logs"),
    children: [
      h(ui.Text, {
        key: "line",
        text: data(""),
        children: h(ui.Button, {
          anchor,
          label: data("2 of 4"),
          variant: "quiet",
          expanded: open,
          onPress: () => set(!open),
        }),
      }),
      h(ui.Popover, {
        key: "card",
        label: data("About"),
        anchor,
        open,
        onDismiss: () => set(false),
        children: data("Steps").data,
      }),
    ],
  });
}
it("opens and closes a card with the button that says so", async () => {
  const app = await mount(Card);
  try {
    const line = page.getByRole("button", { name: "2 of 4" }),
      card = page.getByRole("dialog", { name: "About" });
    const at = line.element();
    expect(at.getAttribute("aria-expanded")).toBe("false");
    await line.click();
    await expect.element(card).toBeVisible();
    expect(at.getAttribute("aria-expanded")).toBe("true");
    expect(at.getAttribute("aria-controls")).toBe(card.element().id);
    await line.click();
    await expect.poll(() => at.getAttribute("aria-expanded")).toBe("false");
    expect(card.query()).toBeNull();
    // The bar is wide, and the words still stand under its title.
    const title = page.getByText("Check team logs").element().getBoundingClientRect();
    expect(at.getBoundingClientRect().top).toBeGreaterThanOrEqual(title.bottom - 1);
  } finally {
    app.unmount();
  }
});

it("keeps a card inside the page its text is on", async () => {
  const view = await mount(CardAtTheEdge);
  try {
    const card = page.getByRole("dialog", { name: "Change" }).element();
    await entered(card);
    const pane = document.querySelector("[data-pane]")?.getBoundingClientRect();
    const { left, right } = card.getBoundingClientRect();
    expect(right).toBeLessThanOrEqual(pane?.right ?? 0);
    expect(left).toBeGreaterThanOrEqual(pane?.left ?? 0);
  } finally {
    view.unmount();
  }
});

function Low({ card = false }: { card?: boolean }) {
  const [attach, anchor] = ui.useAnchor();
  const [open, set] = useState(["first"]),
    [reading, read] = useState(card);
  const notice = (id: string) =>
    open.includes(id) &&
    h(ui.Notice, {
      key: id,
      placement: "page",
      tone: "warning",
      title: data("This is the " + id + " one."),
      message: data("\nA long line about what no longer fits here.".repeat(6)),
      other: { label: data("Show " + id), onPress() {} },
      action: {
        label: data("Settle " + id),
        onPress: () => set((ids) => ids.filter((each) => each !== id)),
      },
      dismissible: true,
    });
  return h(
    "div",
    { style: { width: 370, height: 330 } },
    h(ui.Page, {
      title: data("Report"),
      children: [
        h("p", { key: "text", style: { margin: "100px 0 0" } }, h("span", { ref: attach }, "395")),
        button("Bring the second", () => set(["first", "second"])),
        notice("first"),
        notice("second"),
        h(ui.Popover, {
          key: "card",
          label: data("Change"),
          anchor,
          open: reading,
          onDismiss: () => read(false),
          children: [
            h(ui.Text, { key: "text", text: data("A long sentence. ".repeat(60)) }),
            button("Accept", () => read(false)),
          ],
        }),
      ],
    }),
  );
}
const box = (name: string) => page.getByRole("button", { name }).element().getBoundingClientRect();
it("shows the newest notice of a low page with its buttons, and the other one after it", async () => {
  await page.viewport(844, 390);
  const view = await mount(() => h(Low, {}));
  try {
    await page.getByRole("button", { name: "Bring the second" }).click();
    const text = page.getByText("This is the second one.");
    await expect.element(text).toBeVisible();
    await expect.element(page.getByText("This is the first one.")).not.toBeVisible();
    const words = document.querySelector("[data-tone]:not([data-waiting]) .ui-notice-text");
    expect(words?.getBoundingClientRect().height).toBeLessThanOrEqual(44);
    expect(box("Settle second").bottom).toBeLessThanOrEqual(330);
    expect(box("Dismiss").bottom).toBeLessThanOrEqual(330);

    // The other one does not bring its button to where this one was pressed.
    await page.getByRole("button", { name: "Settle second" }).click();
    await expect.element(text).not.toBeInTheDocument();
    await expect.element(page.getByText("This is the first one.")).not.toBeVisible();
    await page.getByRole("button", { name: "Bring the second" }).hover();
    await expect.element(page.getByRole("button", { name: "Settle first" })).toBeVisible();
  } finally {
    view.unmount();
  }
});
it("keeps a card inside a low page, and the notices out of its way", async () => {
  await page.viewport(844, 390);
  const view = await mount(() => h(Low, { card: true }));
  try {
    const card = page.getByRole("dialog", { name: "Change" }).element();
    await entered(card);
    const at = card.getBoundingClientRect();
    expect(at.top).toBeGreaterThanOrEqual(100);
    expect(at.height).toBeGreaterThanOrEqual(150);
    expect(at.bottom).toBeLessThanOrEqual(330);
    await expect.element(page.getByText("This is the first one.")).not.toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByText("This is the first one.")).toBeVisible();
  } finally {
    view.unmount();
  }
});

function Pages() {
  const [open, show] = useState(false);
  const [, anchor] = ui.useAnchor();
  return h(ui.Stack, {
    children: [
      button("Search"),
      // The page behind the sheet is another one, so the opener is a new button afterwards.
      !open &&
        h(ui.Button, { key: "open", anchor, label: data("Route"), onPress: () => show(true) }),
      h(ui.Sheet, {
        key: "sheet",
        kind: "modal",
        title: data("Map"),
        source: anchor,
        open,
        initialFocus: "first",
        onDismiss: () => show(false),
        children: button("Expand"),
      }),
    ],
  });
}
it("returns focus to the source when closing brings it back", async () => {
  const view = await mount(Pages);
  try {
    await page.getByRole("button", { name: "Route" }).click();
    await expect.poll(focused).toBe("Expand");
    await userEvent.keyboard("{Escape}");
    await expect.poll(focused).toBe("Route");
  } finally {
    view.unmount();
  }
});

function Saving() {
  const [busy, set] = useState(false);
  return h(ui.Sheet, {
    kind: "modal",
    title: data("Rename"),
    open: true,
    initialFocus: "first",
    dismissible: !busy,
    onDismiss() {},
    children: button("Save", () => set(true)),
  });
}
it("keeps a sheet's place among the open layers when it stops being dismissible", async () => {
  const view = await mount(Saving);
  try {
    const [before] = view.open;
    expect(before?.dismissible).toBe(true);
    await page.getByRole("button", { name: "Save" }).click();
    await expect.poll(() => before?.dismissible).toBe(false);
    expect(view.open).toHaveLength(1);
    expect(view.open[0]).toBe(before);
  } finally {
    view.unmount();
  }
});

function Beside() {
  const [open, show] = useState(false);
  return h(ui.Stack, {
    children: [
      button("Review", () => show(true)),
      h(ui.Sheet, {
        key: "sheet",
        kind: "modal",
        placement: "side",
        title: data("Changes"),
        open,
        initialFocus: "first",
        onDismiss: () => show(false),
        children: button("Accept"),
      }),
    ],
  });
}
it("keeps the page in use beside a side sheet", async () => {
  const view = await mount(Beside);
  try {
    await page.getByRole("button", { name: "Review" }).click();
    await expect.poll(focused).toBe("Accept");
    expect(document.querySelector(".ui-scrim")).toBeNull();
    const review = page.getByRole("button", { name: "Review" });
    review.element().focus();
    expect(focused()).toBe("Review");
    await userEvent.keyboard("{Escape}");
    const sheet = page.getByRole("dialog", { name: "Changes" });
    await expect.element(sheet).toBeVisible();
    page.getByRole("button", { name: "Accept" }).element().focus();
    await userEvent.keyboard("{Escape}");
    await expect.element(sheet).not.toBeInTheDocument();
    await expect.poll(focused).toBe("Review");
  } finally {
    view.unmount();
  }
});

function Panes() {
  const [width, resize] = useState(380);
  return h(ui.ShellFrame, {
    form: "desktop",
    nav: false,
    dockMode: "panel",
    dockTitle: data("Chat"),
    dockWidth: width,
    mainMin: 440,
    divider: { label: data("Resize"), min: 320, max: 640, onResize: (next) => resize(next) },
    keyboardInset: 0,
    onDismiss() {},
    children: "Report",
    dock: "Chat",
  });
}
it("resizes a pane by keyboard within the space there is", async () => {
  const view = await mount(Panes);
  const sash = page.getByRole("separator", { name: "Resize" });
  const now = () => Number(sash.element().getAttribute("aria-valuenow"));
  try {
    expect(document.querySelector(".ui-shell-nav")).toBeNull();
    sash.element().focus();
    for (const [key, width] of [
      ["{ArrowLeft}", 396],
      ["{Shift>}{ArrowLeft}{/Shift}", 460],
      ["{ArrowRight}", 444],
      ["{Home}", 320],
      // The main pane never gets the smaller half.
      ["{End}", 600],
    ] as const) {
      await userEvent.keyboard(key);
      await expect.poll(now).toBe(width);
    }
    await page.viewport(1000, 800);
    await expect.poll(now).toBe(500);
    expect(sash.element().getAttribute("aria-valuemax")).toBe("500");
    expect(document.querySelector(".ui-dock")?.getBoundingClientRect().width).toBe(500);
    // Too narrow for both minimums: neither pane is squeezed for the other.
    await page.viewport(570, 800);
    await expect.poll(now).toBe(240);
    // The wish is kept for a wider window, also after a key that cannot move the divider here.
    await userEvent.keyboard("{ArrowRight}{Home}");
    await page.viewport(1200, 800);
    await expect.poll(now).toBe(600);
  } finally {
    view.unmount();
  }
});

function Swapped() {
  return h(ui.ShellFrame, {
    form: "desktop",
    nav: button("Tasks"),
    dockMode: "panel",
    dockTitle: data("Chat"),
    panelContent: "page",
    dockWidth: 440,
    divider: { label: data("Resize"), min: 320, max: 640, onResize() {} },
    keyboardInset: 0,
    onDismiss() {},
    children: button("Report"),
    dock: button("Message"),
  });
}
const at = () => focused() || document.activeElement?.getAttribute("aria-label");
it("leads the Tab key through the panes as they stand on the screen", async () => {
  const view = await mount(Swapped),
    after = document.createElement("button");
  document.body.append(after);
  try {
    page.getByRole("button", { name: "Tasks" }).element().focus();
    for (const name of ["Message", "Resize", "Report"]) {
      await userEvent.keyboard("{Tab}");
      expect(at()).toBe(name);
    }
    await userEvent.keyboard("{Tab}");
    expect(["Tasks", "Message", "Resize", "Report"]).not.toContain(at());
    page.getByRole("button", { name: "Report" }).element().focus();
    for (const name of ["Resize", "Message", "Tasks"]) {
      await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
      expect(at()).toBe(name);
    }
    // It left at the start. From behind the shell it comes back to the pane that is seen last there.
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
    after.focus();
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
    expect(at()).toBe("Report");
  } finally {
    after.remove();
    view.unmount();
  }
});

function Resolving() {
  const [open, show] = useState(false),
    [name, setName] = useState("Night shift"),
    notices = ui.useNotices();
  return h(ui.Page, {
    title: data("Report"),
    children: [
      button("Open", () => show(true)),
      h(ui.Sheet, {
        key: "sheet",
        kind: "modal",
        title: data("Comments"),
        open,
        initialFocus: "first",
        onDismiss: () => show(false),
        children: [
          h(ui.Field, {
            key: "name",
            label: data("Name"),
            value: name,
            onChange: setName,
            maxLength: 12,
            focusOnMount: true,
          }),
          button("Resolve", () =>
            notices.show({
              tone: "info",
              message: data("Comment resolved"),
              action: { label: data("Undo"), onPress() {} },
            }),
          ),
        ],
      }),
    ],
  });
}
it("shows a toast on one line, clear of the layer, and as a stop of its Tab key", async () => {
  const view = await mount(Resolving);
  try {
    await page.getByRole("button", { name: "Open" }).click();
    // A name that is there already is selected, and the field says when it is full.
    await expect.poll(() => String(getSelection())).toBe("Night shift");
    await userEvent.keyboard("A much longer name");
    await expect.element(page.getByLabelText("Name")).toHaveValue("A much longe");
    await expect.element(page.getByText("At most 12 characters")).toBeVisible();

    page.getByRole("button", { name: "Resolve" }).element().focus();
    await userEvent.keyboard("{Enter}");
    const toast = page.getByText("Comment resolved");
    await expect.element(toast).toBeVisible();
    const middles = Array.from(
      document.querySelectorAll('[data-placement="toast"] > *'),
      (part) => {
        const { top, bottom } = part.getBoundingClientRect();
        return Math.round((top + bottom) / 2);
      },
    );
    expect(middles).toHaveLength(3);
    expect(Math.max(...middles) - Math.min(...middles)).toBeLessThanOrEqual(1);
    await userEvent.keyboard("{Tab}");
    expect(focused()).toBe("Undo");
    await userEvent.keyboard("{Tab}");
    expect(document.activeElement?.closest('[role="dialog"]')).not.toBeNull();
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
    expect(focused()).toBe("Undo");

    const { bottom } = document.querySelector(".ui-sheet")?.getBoundingClientRect() ?? {};
    expect(toast.element().getBoundingClientRect().top).toBeGreaterThan(Number(bottom));
  } finally {
    view.unmount();
  }
});

function Hiding({ page: asPage = false }: { page?: boolean }) {
  const [shown, set] = useState(true);
  const open = !shown && button("Open", () => set(true)),
    hide = button("Hide", () => set(false));
  const bar = (title: string, trailing: ReactNode) =>
    h(ui.Bar, { edge: "top", title: data(title), trailing });
  return h(ui.ShellFrame, {
    form: "desktop",
    nav: "Tasks",
    panelContent: asPage ? "page" : "dock",
    dockMode: shown ? "panel" : asPage ? "home" : "hidden",
    dockTitle: data("Chat"),
    dockWidth: 380,
    keyboardInset: 0,
    onDismiss() {},
    children: bar("Report", asPage ? hide : open),
    dock: bar("Talk", asPage ? open : hide),
  });
}
it.each([
  { hides: "the conversation", asPage: false },
  { hides: "the page", asPage: true },
])("gives focus to the way back when $hides goes or comes", async ({ asPage }) => {
  const view = await mount(() => h(Hiding, { page: asPage }));
  try {
    await page.getByRole("button", { name: "Hide" }).click();
    await expect.poll(focused).toBe("Open");
    // WebKit gives a press in the conversation to the pane, so the key is the test there.
    if (asPage) await userEvent.keyboard("{Enter}");
    else await page.getByRole("button", { name: "Open" }).click();
    await expect.poll(focused).toBe("Hide");
  } finally {
    view.unmount();
  }
});

function Reading() {
  const [loaded, load] = useState(false);
  return h(
    "div",
    { style: { height: 200, display: "flex" } },
    button("Load", () => load(true)),
    h(ui.Page, {
      title: data("Report"),
      initialPosition: { id: "second", offset: 20 },
      children:
        loaded &&
        ["first", "second", "third"].map((id) =>
          h("p", { key: id, [READING_KEY_ATTRIBUTE]: id, style: { height: 300, margin: 0 } }),
        ),
    }),
  );
}
it("goes to the saved place once the text that holds it has loaded", async () => {
  const view = await mount(Reading);
  try {
    await page.getByRole("button", { name: "Load" }).click();
    await expect.poll(() => document.querySelector(".ui-page")?.scrollTop).toBe(320);
  } finally {
    view.unmount();
  }
});

function Following() {
  const [items, set] = useState(() => Array.from({ length: 30 }, (_, i) => "Row " + i));
  return h(
    "div",
    { style: { height: 200, display: "flex" } },
    button("Add", () => set([...items, "New"])),
    h(ui.VirtualList<string>, {
      key: "list",
      label: data("Messages"),
      items,
      itemKey: String,
      renderItem: (item) => button(item),
      anchor: "end",
      host: "self",
    }),
  );
}
it("lets keyboard focus leave the end of a list that follows new content", async () => {
  const view = await mount(Following);
  try {
    await expect.element(page.getByRole("button", { name: "Row 29" })).toBeInViewport();
    const rows = Array.from(document.querySelectorAll<HTMLElement>(".ui-item button"));
    const list = document.querySelector(".ui-virtual-list");
    const hidden = rows[0];
    if (!list || !hidden) throw new Error("Missing rows");
    hidden.focus();
    const before = list.scrollHeight;
    // A click from a script leaves the focus where it is.
    page
      .getByRole("button", { name: "Add" })
      .element()
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await expect.poll(() => list.scrollHeight).toBeGreaterThan(before);
    // The list follows its new size with the next frames.
    for (let i = 0; i < 3; i++) await new Promise((resolve) => requestAnimationFrame(resolve));
    const top = hidden.getBoundingClientRect().top;
    expect(document.activeElement).toBe(hidden);
    expect(top).toBeGreaterThanOrEqual(list.getBoundingClientRect().top - 1);
  } finally {
    view.unmount();
  }
});

function Question() {
  const [open, set] = useState(true);
  return h(ui.Stack, {
    children: [
      button("Before"),
      open &&
        h(ui.Decision, {
          key: "decision",
          title: data("Send it?"),
          options: [{ id: "yes", label: data("Send"), role: "primary" }],
          onDecide: () => set(false),
        }),
      button("After"),
    ],
  });
}
it("hands the focus on when a question was answered by keyboard, and leaves it alone after a tap", async () => {
  for (const keyboard of [true, false]) {
    const view = await mount(Question);
    try {
      const send = page.getByRole("button", { name: "Send" });
      if (keyboard) {
        const el = send.element();
        if (el instanceof HTMLElement) el.focus();
        await userEvent.keyboard("{Enter}");
      } else await send.click();
      await expect.poll(() => document.querySelector(".ui-decision")).toBeNull();
      await expect
        .poll(() => document.activeElement === document.body || focused() === "After")
        .toBe(true);
      expect(focused() === "After").toBe(keyboard);
    } finally {
      view.unmount();
    }
  }
});
