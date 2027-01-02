// oxlint-disable-next-line import/no-unassigned-import -- exercise the renderer with its styles
import "@keel-kit/ui-web/styles.css";
import {
  askProductFold,
  type ChatStore,
  chatCopy,
  createChatStore,
  TransportFailures,
} from "@keel-kit/chat-state";
import { memoryChatTransport } from "@keel-kit/chat-state/testing/chat-transport";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { createFormatter, msg } from "@keel-kit/copy";
import type { LogRow } from "@keel-kit/event-log/feed";
import { memoryLogFeed } from "@keel-kit/event-log/testing/log-feed";
import { createHarnessFakes } from "@keel-kit/ui-conformance";
import type { ReadingPositionProps } from "@keel-kit/ui-contracts";
import { SAMPLE_REGISTRY as base } from "@keel-kit/ui-contracts/specimens";
import { createUi } from "@keel-kit/ui-web";
import { Markdown } from "@keel-kit/ui-web/markdown";
import { harnessThemes as themes, webHarness } from "@keel-kit/ui-web/testing/harness";
import { createElement as h, useState } from "react";
import { expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { createChatUi, type ResultRowProps, type TranscriptProps } from "../src/index.ts";
import { describeChatUiConformance } from "../src/testing.ts";

const registry = {
  ...base,
  actions: { ...base.actions, rename: base.actions.more, remove: base.actions.discard },
  rowKinds: { ...base.rowKinds, thread: { leading: ["rename"], trailing: ["remove"] } },
} as const;
const ui = createUi(registry);
const make = () => webHarness({ registry, themes });
function context(themeId = "paper") {
  const fakes = createHarnessFakes();
  return {
    ...fakes,
    themeId,
    form: "desktop",
    pointer: "fine",
    mode: "light",
    formatter: createFormatter("en", fakes.clock),
  } as const;
}
function plain({ text }: { text: string }) {
  return h(ui.Text, { text: { data: text } });
}
const options = {
  registry,
  ui,
  content: { Markdown: plain, Code: plain },
  speakerFor: () => "assistant" as const,
  contexts: () => themes.themes.map((t) => context(t.id)),
};
describeChatUiConformance(make, vitestApi, options);

function sized() {
  const list = document.querySelector<HTMLElement>(".ui-virtual-list");
  if (!list) throw Error("Missing transcript");
  list.style.flex = "none";
  list.style.height = "380px";
  return list;
}
async function mount(
  initial: LogRow["body"][],
  reject = false,
  reading: Pick<TranscriptProps, "showItem" | "limitAction" | keyof ReadingPositionProps> = {},
  result?: Omit<ResultRowProps<typeof registry>, "id">,
) {
  const ctx = context(),
    transport = memoryChatTransport(
      reject ? [{ ok: false, error: TransportFailures.make("rejected", "Closed") }] : [],
    );
  function open(key = "chat") {
    const feed = memoryLogFeed<LogRow["body"]>();
    const store = createChatStore({
      feed,
      clock: ctx.clock,
      transport,
      meta: () => ({}),
      key,
      ids: { next: () => "local" },
      rows: {
        products: [
          askProductFold,
          {
            prefix: "proposal.",
            key: () => "draft",
            fold: (_, r) => r.body,
            standsInFor: () => "r",
          },
          { prefix: "result.", key: () => "result", fold: (_, r) => r.body },
        ],
      },
    });
    let seq = 0;
    function push(...events: LogRow["body"][]) {
      feed.push(events.map((body) => ({ seq: ++seq, at: 1, v: 1, body })));
    }
    feed.phase("live");
    return { feed, store, push };
  }
  const { feed, store, push } = open();
  const chat = createChatUi({
    ...options,
    scheduler: ctx.scheduler,
    chainCollapse: { afterSteps: 3 },
    products: {
      "proposal.": () => plain({ text: "Review changes" }),
      "result.": ({ key }, _, { ResultRow }) => result && h(ResultRow, { id: key, ...result }),
    },
  });
  push(...initial);
  let show: ((store: ChatStore) => void) | undefined;
  function App() {
    const [current, change] = useState(store);
    show = change;
    return h(chat.Chat, {
      store: current,
      ...reading,
      composer: { images: false, placeholder: msg(chatCopy, "draft") },
    });
  }
  const spec = await make().renderApp(h(App), ctx, { namespaces: [chatCopy] });
  const list = sized();
  if (initial.length)
    await expect.poll(() => list.querySelectorAll(".ui-item").length).toBeGreaterThan(0);
  return {
    ctx,
    store,
    feed,
    list,
    push,
    transport,
    /** Puts an empty store in place of this one, of the same chat as an app does when access changes. */
    replace(key?: string) {
      const next = open(key);
      show?.(next.store);
      return next;
    },
    close() {
      spec.unmount();
      store.dispose();
    },
  };
}
const promptEvent = (itemId: string) => ({
  type: "item_open",
  kind: "prompt",
  itemId,
  content: [{ type: "text", text: itemId }],
});
it("returns to the latest message on a local send while reading earlier messages", async () => {
  const app = await mount(Array.from({ length: 40 }, (_, i) => promptEvent(String(i))));
  const { list } = app;
  const gap = () => list.scrollHeight - list.clientHeight - list.scrollTop;
  try {
    await expect.poll(() => list.scrollTop).toBeGreaterThan(0);
    const scrolled = new Promise<void>((done) => {
      list.addEventListener("scroll", () => done(), { once: true });
    });
    list.scrollTop = 0;
    await scrolled;
    const height = list.scrollHeight;
    app.push(promptEvent("incoming"));
    await expect.poll(() => list.scrollHeight).toBeGreaterThan(height);
    expect(list.scrollTop).toBe(0);
    await app.store.send([{ type: "text", text: "Outgoing" }]);
    await expect.poll(gap).toBe(0);
    await expect.poll(() => list.textContent).toContain("Outgoing");
  } finally {
    app.close();
  }
});

it("brings the message it is asked for on screen and gives it the focus", async () => {
  const events = Array.from({ length: 40 }, (_, i) => promptEvent("message " + i));
  const app = await mount(events, false, { showItem: { itemId: "message 7" } });
  const { list } = app;
  const focused = () => (list.contains(document.activeElement) ? document.activeElement : null);
  try {
    await expect.poll(() => focused()?.textContent).toContain("message 7");
    const top = (focused()?.getBoundingClientRect().top ?? 0) - list.getBoundingClientRect().top;
    expect(Math.abs(top)).toBeLessThan(2);
  } finally {
    app.close();
  }
});

it("quotes a message above the draft and hands the focus back to it", async () => {
  const app = await mount([promptEvent("First line\nSecond line")]);
  try {
    app.store.setDraft({ ...app.store.getState().draft, text: "My reply" });
    await page.getByRole("button", { name: "Message actions" }).click();
    await expect.element(page.getByRole("menuitem", { name: "Copy message" })).toBeVisible();
    await page.getByRole("menuitem", { name: "Quote in reply" }).click();
    const draft = page.getByRole("textbox", { name: "Write a message" });
    await expect.element(draft).toHaveValue("> First line\n> Second line\n\nMy reply");
    await expect.element(draft).toHaveFocus();
  } finally {
    app.close();
  }
});

it("quotes only the selected words when there are some", async () => {
  const app = await mount([promptEvent("First line. Second line.")]);
  try {
    const words = page.getByText("First line. Second line.").element();
    const text = words.firstChild;
    if (!text) throw Error("Missing message");
    document.getSelection()?.setBaseAndExtent(text, 0, text, 11);
    await userEvent.click(words, { button: "right", position: { x: 12, y: 8 } });
    await page.getByRole("menuitem", { name: "Quote in reply" }).click();
    const draft = page.getByRole("textbox", { name: "Write a message" });
    await expect.element(draft).toHaveValue("> First line.\n\n");
  } finally {
    app.close();
  }
});

const button = (name: string) => page.getByRole("button", { name, exact: true });

const answer = (turnId: string, outcome: string) => [
  { type: "turn_started", turnId, clientIds: [] },
  { type: "item_open", kind: "text", itemId: "text " + turnId, text: "Answer " + turnId },
  { type: "turn_ended", turnId, outcome },
];

// The first message in view with its distance from the top edge.
const place = (list: HTMLElement) => {
  const { top } = list.getBoundingClientRect();
  for (const item of list.querySelectorAll<HTMLElement>(".ui-item")) {
    const box = item.getBoundingClientRect();
    if (box.bottom > top) return [item.dataset.itemKey, Math.round(box.top - top)];
  }
  return undefined;
};

const command = async (name: string) => {
  await page.getByRole("button", { name: /^Tide tables/ }).click({ button: "right" });
  await page.getByRole("menuitem", { name }).click();
};

it("draws a line only under an answer that did not finish, and names speakers for a screen reader", async () => {
  const app = await mount([...answer("one", "completed"), ...answer("two", "interrupted")]);
  try {
    expect(app.list.querySelectorAll(".ui-item")).toHaveLength(3);
    expect(app.list.querySelectorAll(".ui-divider")).toHaveLength(1);
    expect(app.list.textContent).toContain("Stopped");
    const name = app.list.querySelector(".ui-message-head");
    expect(name?.textContent).toContain("Assistant");
    expect(name?.getBoundingClientRect().width).toBeLessThanOrEqual(1);
  } finally {
    app.close();
  }
});

it("keeps the reader's place when the list changes before the scroll event arrives", async () => {
  const app = await mount(Array.from({ length: 40 }, (_, i) => promptEvent(String(i))));
  const { list } = app;
  try {
    await expect.poll(() => list.scrollTop).toBeGreaterThan(200);
    list.scrollTop -= 200;
    const { scrollTop } = list;
    list.querySelector(".ui-item")?.append(document.createTextNode(""));
    await expect.poll(() => list.dataset.state).toBe("rest");
    expect(list.scrollTop).toBe(scrollTop);
  } finally {
    app.close();
  }
});

it("offers to open and to copy a link in Markdown", async () => {
  const view = await make().renderApp(
    h(ui.Menu, {
      label: { data: "Message actions" },
      items: [],
      children: h(Markdown, { text: "See [the guide](https://example.org/guide)." }),
    }),
    context(),
  );
  try {
    const link = page.getByRole("link", { name: "the guide" });
    await expect.element(link).toHaveAttribute("href", "https://example.org/guide");
    await link.click({ button: "right" });
    await expect.element(page.getByRole("menuitem", { name: "Copy link" })).toBeVisible();
  } finally {
    view.unmount();
  }
});

it("runs an action once and keeps what came of it in its own chat", async () => {
  let runs = 0,
    finish: ((reason?: { data: string }) => void) | undefined;
  const undo = {
    id: "undo",
    label: { data: "Undo" },
    done: { data: "Undone" },
    run: () => {
      runs++;
      return new Promise<{ data: string } | undefined>((resolve) => {
        finish = resolve;
      });
    },
  };
  const row = { title: { data: "Edited Shift totals" }, line: { data: "4 places" } };
  const result = { ...row, actions: [undo] };
  const app = await mount([{ type: "result.made" }], false, {}, result);
  try {
    // Safari gives a button no focus for a mouse press, so the keyboard shows that a busy button keeps it.
    const pressed = button("Undo").element();
    if (!(pressed instanceof HTMLElement)) throw Error("Missing button");
    pressed.focus();
    await userEvent.keyboard("{Enter}");
    // The app says something else about the row while the action runs.
    result.line = { data: "5 places" };
    app.push({ type: "result.made" });
    await expect.element(page.getByText("5 places")).toBeVisible();
    expect(document.activeElement).toBe(pressed);
    pressed.click();
    expect(runs).toBe(1);
    finish?.({ data: "Too late" });
    await expect.element(page.getByText("Too late")).toBeVisible();
    await button("Undo").click();
    finish?.();
    await expect.element(page.getByText("Undone")).toBeVisible();
    app.replace("another chat").push({ type: "result.made" });
    await expect.element(button("Undo")).toBeVisible();
  } finally {
    app.close();
  }
});

it("keeps the line under a title that opens something clear of the actions", async () => {
  const app = await mount(
    [{ type: "result.made" }],
    false,
    {},
    {
      title: { data: "Check team logs" },
      line: { data: "Comparing the figures of both shifts with the logs of every team · 2 of 4" },
      icon: "edit",
      actions: [
        { id: "open", label: { data: "Open" }, run() {} },
        { id: "stop", label: { data: "Stop" }, run() {} },
      ],
      onOpen() {},
    },
  );
  try {
    app.list.style.width = "348px";
    await expect.element(button("Check team logs")).toBeVisible();
    const title = button("Check team logs").element();
    const line = page.getByRole("status").filter({ hasText: "Comparing the figures" }).element();
    await expect.poll(() => line.scrollWidth).toBeGreaterThan(line.clientWidth);
    const [name, said, open] = [title, line, button("Open").element()].map((el) =>
      el.getBoundingClientRect(),
    );
    if (!name || !said || !open) throw Error("Missing place");
    expect(said.top).toBeGreaterThanOrEqual(name.bottom);
    expect(said.right).toBeLessThanOrEqual(open.left);
    const middle = (name.top + said.bottom) / 2;
    expect(Math.abs(middle - (open.top + open.bottom) / 2)).toBeLessThan(2);
  } finally {
    app.close();
  }
});

it("puts an action behind the swipe of the registry's row", async () => {
  let undone = 0,
    shown = 0;
  const app = await mount(
    [{ type: "result.made" }],
    false,
    {},
    {
      kind: "thread",
      title: { data: "Edited Shift totals" },
      actions: [
        {
          id: "show",
          label: { data: "Show" },
          run: () => {
            shown++;
          },
        },
        {
          id: "undo",
          label: { data: "Undo" },
          swipe: "rename",
          done: { data: "Undone" },
          run: () => {
            undone++;
          },
        },
      ],
    },
  );
  try {
    const behind = app.list.querySelector<HTMLElement>('.ui-row [data-part="rename"]');
    if (!behind) throw Error("Nothing behind the row");
    app.list.querySelector<HTMLElement>(".ui-row-face")?.focus();
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => shown).toBe(1);
    behind.click();
    await expect.poll(() => app.list.textContent).toContain("Undone");
    expect(undone).toBe(1);
    expect(app.list.querySelector('.ui-row [data-part="rename"]')).toBeNull();
  } finally {
    app.close();
  }
});

const settled = () =>
  new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
it("keeps the place when the chat gets another store, is hidden or is read again", async () => {
  // Long enough that the rows around the place are not those a list shows from its top.
  const events = Array.from({ length: 100 }, (_, i) => promptEvent(String(i)));
  const app = await mount(events);
  try {
    await expect.poll(() => app.list.scrollTop).toBeGreaterThan(3000);
    await expect.poll(() => app.list.dataset.state).toBe("pinned");
    app.list.scrollTop = 3000;
    await expect.poll(() => app.list.dataset.state).toBe("rest");
    await settled();
    const before = place(app.list);
    const next = app.replace();
    await expect.poll(() => app.list.isConnected).toBe(false);
    const list = sized();
    next.push(...events);
    await expect.poll(() => place(list)).toEqual(before);
    list.style.display = "none";
    await settled();
    list.style.display = "";
    await settled();
    expect(place(list)).toEqual(before);
    next.feed.phase("replaying");
    next.feed.reset();
    await expect.poll(() => list.querySelectorAll(".ui-item").length).toBe(0);
    await settled();
    const older = { type: "item_open", kind: "text", itemId: "older", text: "Earlier" };
    next.push(older, ...events);
    next.feed.phase("live");
    await expect.poll(() => place(list)).toEqual(before);
    await expect.element(button("New answer")).not.toBeInTheDocument();
    // The new store counts its own messages from zero. Only one that is sent now asks for the end.
    await next.store.send([{ type: "text", text: "Reply" }]);
    await expect.poll(() => list.scrollHeight - list.clientHeight - list.scrollTop).toBe(0);
  } finally {
    app.close();
  }
});

it("offers the way to a new answer or question without moving what is being read", async () => {
  const app = await mount(Array.from({ length: 40 }, (_, i) => promptEvent(String(i))));
  const { list } = app;
  try {
    await expect.poll(() => list.scrollTop).toBeGreaterThan(600);
    // A list says "rest" until its first scroll arrives, so wait for it to stand at its end.
    await expect.poll(() => list.dataset.state).toBe("pinned");
    list.scrollTop = 600;
    await expect.poll(() => list.dataset.state).toBe("rest");
    await settled();
    app.push({ type: "item_open", kind: "text", itemId: "answer", text: "Here it is" });
    await expect.element(button("New answer")).toBeVisible();
    expect(list.scrollTop).toBe(600);
    app.push(permission);
    await expect.element(button("New question")).toBeVisible();
    expect(list.scrollTop).toBe(600);
    await button("New question").click();
    await expect.poll(() => list.scrollHeight - list.clientHeight - list.scrollTop).toBe(0);
    await expect.element(button("New question")).not.toBeInTheDocument();
  } finally {
    app.close();
  }
});

const round = () =>
  Array.from(document.querySelectorAll(".ui-send"), (at) => at.getAttribute("aria-label"));
const focusedRow = () => document.activeElement?.closest<HTMLElement>(".ui-item")?.innerText.trim();
const factNames = () => Array.from(document.querySelectorAll("dt"), (name) => name.textContent);
it("says what happens until the first word, with one button for Stop and Send", async () => {
  const lookup = { name: "search", family: "search", input: { query: "tides" } };
  const app = await mount([promptEvent("q"), { type: "turn_started", turnId: "t", clientIds: [] }]);
  const moving = () => app.list.querySelector(".ui-card[aria-busy=true]")?.textContent;
  try {
    await expect.poll(moving).toBe("Thinking…");
    expect(round()).toEqual(["Stop"]);
    app.store.setDraft({ text: "And the wind?" });
    await expect.poll(round).toEqual(["Send"]);
    app.push({ type: "item_open", kind: "tool", itemId: "s", tool: lookup });
    await expect.poll(moving).toBe('Searching for "tides"…');
    app.push({ type: "item_final", itemId: "s", output: "High at noon" });
    app.push({ type: "item_open", kind: "text", itemId: "a", text: "High at noon." });
    await expect.poll(moving).toBeUndefined();
    expect(app.list.textContent).toContain('Searched for "tides"');
  } finally {
    app.close();
  }
});

it("leads past the conversation, and through its older messages with the arrow keys", async () => {
  const app = await mount(["1", "2", "3"].map(promptEvent));
  try {
    await userEvent.tab();
    await expect.element(button("Skip to message box")).toHaveFocus();
    await userEvent.tab();
    expect(focusedRow()).toContain("3");
    await userEvent.keyboard("{ArrowUp}");
    expect(focusedRow()).toContain("2");
    await userEvent.keyboard("{ArrowDown}");
    await userEvent.tab();
    expect(document.activeElement?.matches(".ui-draft")).toBe(true);
    const skip = document.querySelector<HTMLElement>(".ui-skip button");
    skip?.focus();
    await userEvent.keyboard("{Enter}");
    expect(document.activeElement?.matches(".ui-draft")).toBe(true);
  } finally {
    app.close();
  }
});

it("says in the row what came of an action and then offers nothing", async () => {
  const pointed: boolean[] = [];
  let reason: string | undefined = "Someone changed these words since.";
  const app = await mount(
    [{ type: "result.made" }],
    false,
    {},
    {
      title: { data: "Edited Shift totals" },
      line: { data: "4 places" },
      icon: "edit",
      actions: [
        { id: "show", label: { data: "Show" }, run() {} },
        {
          id: "undo",
          label: { data: "Undo" },
          done: { data: "Undone" },
          async run() {
            return reason === undefined ? undefined : { data: reason };
          },
        },
      ],
      onPoint: (active) => pointed.push(active),
    },
  );
  try {
    const row = button("Undo").element().closest(".ui-menu-target");
    const height = row?.getBoundingClientRect().height;
    // From one button of the row to the next is still the same row.
    button("Show").element().focus();
    button("Undo").element().focus();
    await button("Show").hover();
    expect(pointed).toEqual([true]);
    await button("Undo").click();
    await expect.element(page.getByText("Someone changed these words since.")).toBeVisible();
    reason = undefined;
    button("Undo").element().focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("Undone")).toBeVisible();
    // The button is gone. The row keeps the focus and the height.
    await expect.poll(() => document.activeElement).toBe(row);
    expect(row?.getBoundingClientRect().height).toBe(height);
    await expect.element(button("Undo")).not.toBeInTheDocument();
    await expect.element(button("Show")).not.toBeInTheDocument();
    expect(app.list.textContent).not.toContain("Someone changed");
    await userEvent.hover(document.body, { position: { x: 1, y: 1 } });
    // The keyboard is still on the row.
    expect(pointed).toEqual([true]);
    page.getByRole("textbox").element().focus();
    await expect.poll(() => pointed.at(-1)).toBe(false);
  } finally {
    app.close();
  }
});

it("keeps a restored transcript position until the next local send", async () => {
  const events = Array.from({ length: 40 }, (_, i) => promptEvent(String(i)));
  let saved: ReadingPositionProps["initialPosition"];
  const first = await mount(events, false, {
    onPositionChange(position) {
      saved = position ?? undefined;
    },
  });
  try {
    await expect.poll(() => first.list.scrollTop).toBeGreaterThan(0);
    first.list.scrollTop = 12;
    await expect.poll(() => saved?.offset).toBe(12);
  } finally {
    first.close();
  }
  if (!saved) throw Error("Missing reading position");
  const app = await mount(events, false, { initialPosition: saved });
  const { list } = app;
  try {
    await expect.poll(() => list.scrollTop).toBe(12);
    const height = list.scrollHeight;
    app.push(promptEvent("Another message"));
    await expect.poll(() => list.scrollHeight).toBeGreaterThan(height);
    expect(list.scrollTop).toBe(12);
    await app.store.send([{ type: "text", text: "Reply" }]);
    await expect.poll(() => list.scrollHeight - list.clientHeight - list.scrollTop).toBe(0);
  } finally {
    app.close();
  }
});

it.each(["failed", "queued"] as const)(
  "separates the %s status from the prompt",
  async (delivery) => {
    const app = await mount([
      {
        type: "item_open",
        kind: "prompt",
        itemId: "p",
        delivery,
        content: [{ type: "text", text: "Can we swim?" }],
      },
    ]);
    try {
      const prompt = app.list.querySelector(".ui-message .ui-text"),
        status = page.getByText(/^(Could not send|Not read yet)$/).element();
      if (!prompt) throw Error("Missing prompt");
      expect(status.getBoundingClientRect().top).toBeGreaterThan(
        prompt.getBoundingClientRect().bottom,
      );
    } finally {
      app.close();
    }
  },
);
function press(label: string) {
  const found = Array.from(document.querySelectorAll("button")).find(
    (b) => b.textContent === label,
  );
  if (!found) throw Error("No control: " + label);
  found.click();
}
const permission = {
  type: "request_open",
  request: { kind: "permission", requestKey: "r", offered: ["deny", "allow_once"] },
};
it("collects denial feedback and keeps the decision open on rejection", async () => {
  const app = await mount([permission], true);
  try {
    const reason = page.getByLabelText("Reason for denying");
    expect(reason.query()).toBeNull();
    press("Add a reason");
    await expect.poll(() => document.activeElement === reason.query()).toBe(true);
    await userEvent.keyboard("Wait{Enter}");
    await expect.poll(() => app.list.textContent).toContain("Request declined");
    expect(app.transport.requests[0]?.command).toMatchObject({
      op: "respond",
      decision: { kind: "deny", message: "Wait" },
    });
    await expect.element(reason).toHaveValue("Wait");
  } finally {
    app.close();
  }
});
it("shows a question that is higher than the chat from its beginning", async () => {
  const app = await mount(["a", "b", "c", "d"].map((id) => promptEvent(id)));
  try {
    app.list.style.height = "100px";
    app.push(permission);
    const top = () => {
      const title = app.list.querySelector(".ui-decision-title")?.getBoundingClientRect();
      return title ? title.top - app.list.getBoundingClientRect().top : -1;
    };
    await expect.poll(top).toBeGreaterThanOrEqual(0);
    expect(top()).toBeLessThan(40);
    // From here on the reader decides, and the end is where the list ends.
    app.list.dispatchEvent(new WheelEvent("wheel"));
    app.list.scrollTop = app.list.scrollHeight;
    await expect.poll(top).toBeLessThan(0);
  } finally {
    app.close();
  }
});
it("renders only the replacing proposal and restores closed cards", async () => {
  const app = await mount([
    permission,
    { type: "proposal.open" },
    ...["expired", "answered"].flatMap((how) => [
      { type: "request_open", request: { ...permission.request, requestKey: how } },
      { type: "request_closed", requestKey: how, how },
    ]),
  ]);
  try {
    expect(app.list.textContent).toContain("Review changes");
    expect(app.list.textContent).toContain("Request expired");
    expect(app.list.textContent).toContain("Answered");
    expect(app.list.textContent).not.toContain("Deny");
  } finally {
    app.close();
  }
});
it("routes own words through a suspended ask", async () => {
  const app = await mount([
    {
      type: "ask.posted",
      askId: "place",
      allowOther: true,
      questions: [
        { id: "where", prompt: "Where?", multiSelect: false, allowOther: true, options: [] },
      ],
    },
  ]);
  try {
    expect(app.list.textContent).not.toContain("Cancel");
    const check = app.list.querySelector<HTMLElement>(".ui-checkbox");
    check?.click();
    await expect.poll(() => app.list.querySelector("input.ui-field")).toBeTruthy();
    const field = app.list.querySelector("input.ui-field");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, "Home");
    field?.dispatchEvent(new Event("input", { bubbles: true }));
    await expect.poll(() => app.list.textContent).toContain("Answer");
    press("Answer");
    await expect
      .poll(() => app.transport.requests[0]?.command)
      .toMatchObject({
        op: "send",
        meta: { askId: "place", askAnswer: { answers: { where: { other: "Home" } } } },
      });
  } finally {
    app.close();
  }
});
it("keeps an unfolded waiting subagent mounted when another step arrives", async () => {
  const tool = {
    type: "item_open",
    kind: "tool",
    tool: { name: "lookup", family: "read", input: null },
  };
  const app = await mount([
    { ...tool, itemId: "a" },
    { ...tool, parentId: "a", itemId: "b" },
    { ...permission, request: { ...permission.request, itemId: "b" } },
  ]);
  try {
    const first = app.list.querySelector(".ui-card button");
    expect(app.list.querySelector(".ui-card")?.textContent).toBe("Needs your input · Lookup");
    press("Needs your input · Lookup");
    await expect.poll(() => app.list.querySelectorAll(".ui-card").length).toBe(3);
    app.push({ type: "item_final", itemId: "b", output: "Done" });
    await expect.poll(() => app.store.getState().transcript.items.get("b")?.final).toBe(true);
    expect(app.list.querySelector(".ui-card button")).toBe(first);
  } finally {
    app.close();
  }
});
it("drains deltas without live chatter, snaps on reduced motion and announces transitions", async () => {
  const app = await mount([
    { type: "turn_started", turnId: "t", clientIds: [] },
    { type: "item_open", itemId: "m", kind: "text", text: "First" },
  ]);
  const live = () => app.list.parentElement?.querySelector(".ui-live-region")?.textContent;
  try {
    const delta = {
      type: "item_delta",
      itemId: "m",
      channel: "text",
      text: " paragraph of journal entries",
    };
    app.push(delta);
    await expect
      .poll(() => app.store.getState().transcript.items.get("m")?.text)
      .toContain(delta.text);
    app.ctx.scheduler.advance(32);
    await expect.poll(() => app.list.textContent).toContain("First p");
    expect(app.list.textContent).not.toContain(delta.text);
    expect(live()).toBe("");
    app.ctx.prefs.set({ reducedMotion: true });
    await expect.poll(() => app.list.textContent).toContain(delta.text);
    app.push({ type: "turn_ended", turnId: "t", outcome: "completed" });
    await expect.poll(live).toBe("Reply complete");
    app.ctx.scheduler.advance(16);
    await expect.poll(live).toBe("");
    app.push({
      ...permission,
      request: { ...permission.request, requestKey: "unasked" },
      by: "policy",
    });
    app.ctx.scheduler.advance(16);
    expect(live()).toBe("");
    app.push(permission);
    app.ctx.scheduler.advance(16);
    await expect.poll(live).toBe("Needs your input");
    app.ctx.scheduler.advance(16);
    await expect.poll(live).toBe("");
    app.feed.phase("offline");
    app.ctx.scheduler.advance(16);
    await expect.poll(live).toBe("Offline");
  } finally {
    app.close();
  }
});
it("preserves the chain root and its expansion across a second top-level tool", async () => {
  const tool = {
    type: "item_open",
    kind: "tool",
    tool: { name: "lookup", family: "read", input: null },
  };
  const app = await mount([{ ...tool, itemId: "one" }]);
  try {
    const chain = app.list.querySelector(".ui-card");
    const step = () => app.list.querySelector(".ui-card .ui-card button");
    const first = step();
    // One step needs no heading over it.
    expect(app.list.querySelector(".ui-card button")).toBe(first);
    press("Lookup");
    await expect.poll(() => first?.getAttribute("aria-expanded")).toBe("true");
    app.push({ ...tool, itemId: "two" });
    await expect.poll(() => app.list.querySelectorAll(".ui-card").length).toBe(3);
    expect(app.list.querySelector(".ui-card")).toBe(chain);
    expect(step()).toBe(first);
    expect(first?.getAttribute("aria-expanded")).toBe("true");
  } finally {
    app.close();
  }
});

it("shows what an action changes at once, and all of it where there is a risk", async () => {
  const request = {
    ...permission.request,
    title: "Only reading",
    tool: {
      name: "save",
      family: "write",
      input: { path: "log.md", overwrite: true, password: "hidden" },
    },
  };
  for (const risk of ["ordinary", "guarded"]) {
    const app = await mount([{ ...permission, request: { ...request, risk } }]);
    try {
      expect(app.list.textContent).toContain('Write to "log.md"?');
      expect(app.list.textContent).toContain("[redacted]");
      expect(app.list.textContent).not.toContain("Only reading");
      expect(app.list.textContent).not.toContain("hidden");
      if (risk === "ordinary") {
        expect(factNames()).toEqual(["Overwrite", "Password"]);
        press("More");
        await expect.poll(factNames).toEqual(["Overwrite", "Password", "Tool", "Path"]);
      } else expect(factNames().toSorted()).toEqual(["Overwrite", "Password", "Path", "Tool"]);
    } finally {
      app.close();
    }
  }
});

const plan = { name: "ExitPlanMode", family: "other", input: { plan: "1. Change the line" } };
it("shows a plan once, says what approving it does and takes a reason for a denial", async () => {
  const app = await mount([
    {
      ...permission,
      request: {
        ...permission.request,
        offered: ["allow_once", "deny"],
        risk: "decision",
        tool: plan,
      },
    },
  ]);
  try {
    await expect.element(page.getByText("Carry out this plan?")).toBeVisible();
    await expect.element(page.getByText("The chat then leaves Plan.")).toBeVisible();
    expect(app.list.textContent).not.toContain("Allow once");
    await expect.element(page.getByRole("button", { name: "Add a reason" })).toBeVisible();
    expect(app.list.textContent).not.toContain("Tool");
    expect(app.list.textContent?.split("Change the line")).toHaveLength(2);
    press("Carry out");
    await expect
      .poll(() => app.transport.requests[0]?.command)
      .toMatchObject({ op: "respond", decision: { kind: "allow", scope: "once" } });
  } finally {
    app.close();
  }
});

it("words a closed question by who or what decided it", async () => {
  const closed = (
    requestKey: string,
    decision: Record<string, string>,
    o: { by?: string; how?: string; tool?: typeof plan; mode?: string } = {},
  ) => [
    {
      type: "request_open",
      request: { ...permission.request, requestKey, ...(o.tool && { tool: o.tool }) },
    },
    ...(o.mode ? [{ type: "settings", settings: { mode: o.mode } }] : []),
    {
      type: "request_closed",
      requestKey,
      decision,
      how: o.how ?? "answered",
      by: o.by ?? "person",
    },
  ];
  const allow = { kind: "allow", scope: "once" },
    deny = { kind: "deny", message: "" },
    cancel = { kind: "cancel" };
  const app = await mount([
    { type: "settings", settings: { mode: "auto" } },
    ...closed("allowed", allow),
    ...closed("mode allowed", allow, { by: "policy", mode: "full" }),
    ...closed("mode denied", deny, { by: "policy", mode: "read" }),
    ...closed("expired", deny, { by: "policy", how: "expired" }),
    ...closed("plan", allow, { tool: plan }),
    ...closed("stopped", cancel, { how: "cancelled" }),
  ]);
  try {
    app.list.style.height = "1200px";
    const cards = () =>
      Array.from(app.list.querySelectorAll(".ui-card"), (card) => card.textContent);
    await expect
      .poll(cards)
      .toEqual([
        "Allowed once · Action and scope unavailable",
        "Allowed by the new mode · Action and scope unavailable",
        "Denied by the new mode · Action and scope unavailable",
        "Request expired · Action and scope unavailable",
        "Carried out · Plan",
        "Cancelled · Action and scope unavailable",
      ]);
  } finally {
    app.close();
  }
});

const chosen = (name: string) => page.getByRole("button", { name: "Mode: " + name });
const item = (name: string, checked = false) =>
  expect.element(page.getByRole("menuitemradio", { name, exact: true, checked })).toHaveFocus();
it("picks a mode from the keyboard and stays on the old one when the change fails", async () => {
  const app = await mount([
    {
      type: "session_ready",
      handle: "h",
      settings: { mode: "default" },
      offers: { modes: ["plan", "default", "acceptEdits", "auto"] },
    },
    promptEvent("first"),
    permission,
  ]);
  try {
    const ask = chosen("Ask").element();
    if (!(ask instanceof HTMLElement)) throw Error("Missing mode control");
    ask.focus();
    await userEvent.keyboard("{Enter}");
    await item("Ask", true);
    await userEvent.keyboard("{ArrowDown}");
    await item("Edits");
    await userEvent.keyboard("{Home}");
    await item("Plan");
    await userEvent.keyboard("{Enter}");
    await expect.element(chosen("Plan")).toHaveFocus();
    expect(app.transport.requests.at(-1)?.command).toEqual({
      op: "configure",
      settings: { mode: "plan" },
    });
    app.push({ type: "settings", settings: { mode: "default" }, pending: { mode: "plan" } });
    const later = page.getByText("From the next answer · The open question still counts");
    await expect.element(later).toBeVisible();
    await expect.element(later).toHaveRole("status");
    await expect.element(chosen("Plan").getByText("Plan", { exact: true })).toBeVisible();
    await expect.element(chosen("Plan")).toHaveFocus();
    app.push({ type: "settings", settings: { mode: "plan" } });
    await expect.element(later).not.toBeInTheDocument();
    const still = page.getByText("The open question still counts", { exact: true });
    await expect.element(still).toBeVisible();
    app.push({ type: "request_closed", requestKey: "r", how: "answered", by: "person" });
    await expect.element(still).not.toBeInTheDocument();

    app.transport.dispatch = async () => ({
      ok: false,
      error: TransportFailures.make("rejected", "Closed"),
    });
    await userEvent.keyboard(" ");
    await item("Plan", true);
    await userEvent.keyboard("{ArrowDown}");
    await item("Ask");
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("Could not change the mode")).toBeVisible();
    await expect.element(chosen("Plan")).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await item("Plan", true);
    await userEvent.keyboard("{Escape}");
    await expect.element(chosen("Plan")).toHaveFocus();
    expect(document.querySelector("[role=menu]")).toBeNull();
  } finally {
    app.close();
  }
});

it("keeps a conversation's commands in its menu and asks before deleting", async () => {
  const ctx = context(),
    done: string[] = [];
  const { ThreadList } = createChatUi({
    ...options,
    scheduler: ctx.scheduler,
    chainCollapse: { afterSteps: 3 },
  });
  const threads = [
    { key: "a", title: { data: "Tide tables" }, updatedAt: 0, unseen: 0, phase: "idle" as const },
  ];
  const view = await make().renderApp(
    h(ThreadList, {
      source: { threads: () => threads, subscribe: () => () => {} },
      onSelect: () => {},
      onRename: (key, title) => done.push("rename " + key + " " + title),
      onRemove: (key) => done.push("remove " + key),
    }),
    ctx,
    { namespaces: [chatCopy] },
  );
  try {
    await expect.element(button("Delete")).not.toBeInTheDocument();
    await command("Rename");
    await userEvent.fill(page.getByRole("textbox", { name: "Rename" }), "Tides");
    await button("Save").click();
    await command("Delete");
    expect(done).toEqual(["rename a Tides"]);
    await button("Confirm deletion").click();
    expect(done).toEqual(["rename a Tides", "remove a"]);
  } finally {
    view.unmount();
  }
});

const box = () => page.getByRole("textbox", { name: "Write a message" });
const ops = (app: Awaited<ReturnType<typeof mount>>) =>
  app.transport.requests.map(({ command: c }) => (c.op === "send" ? c.clientId : c.op));
const focusOn = (name: string) => {
  const at = button(name).element();
  if (!(at instanceof HTMLElement)) throw Error("Missing " + name);
  at.focus();
  return at;
};
const ending = (turnId: string, reason?: string) => ({
  type: "turn_ended",
  turnId,
  outcome: reason ? "failed" : "interrupted",
  ...(reason && { reason }),
});

it("goes on from the last answer that was left off, and keeps the keyboard's place", async () => {
  const app = await mount([...answer("one", "interrupted"), ...answer("two", "interrupted")]);
  const line = (word: string) =>
    Array.from(app.list.querySelectorAll(".ui-card")).filter((at) => at.textContent.includes(word));
  try {
    expect(line("Stopped")).toHaveLength(2);
    expect(line("Continue")).toHaveLength(1);
    const { height } = line("Continue")[0]?.getBoundingClientRect() ?? {};
    focusOn("Continue");
    await userEvent.keyboard("{Enter}{Enter}");
    await expect.element(button("Continue")).not.toBeInTheDocument();
    expect(ops(app)).toEqual(["continue:two"]);
    await expect.poll(() => document.activeElement?.textContent).toBe("Stopped");
    expect(line("Stopped")[1]?.getBoundingClientRect().height).toBe(height);
    app.push(
      { ...promptEvent("p"), clientId: "continue:two" },
      { type: "turn_started", turnId: "three", clientIds: ["continue:two"] },
      ending("three", "lost"),
    );
    await expect
      .poll(() => line("Continue").map((at) => at.textContent))
      .toEqual(["InterruptedContinue"]);
  } finally {
    app.close();
  }
});

it("offers what the app has for a limit, and goes on once that worked", async () => {
  const log = [{ type: "turn_started", turnId: "t", clientIds: [] }, ending("t", "limit")];
  const plainly = await mount(log);
  await expect.element(page.getByText("Limit reached")).toBeVisible();
  await expect.element(button("Continue")).not.toBeInTheDocument();
  plainly.close();

  let reason: string | undefined = "Only the owner can raise it.";
  const app = await mount(log, false, {
    limitAction: {
      label: { data: "Raise and continue" },
      run: async () => (reason === undefined ? undefined : { data: reason }),
    },
  });
  try {
    await button("Raise and continue").click();
    await expect.element(page.getByText("Only the owner can raise it.")).toBeVisible();
    expect(ops(app)).toEqual([]);
    reason = undefined;
    await button("Raise and continue").click();
    await expect.poll(() => ops(app)).toEqual(["continue:t"]);
    await expect.element(button("Raise and continue")).not.toBeInTheDocument();
  } finally {
    app.close();
  }
});

it("says under a message that it is not read yet, and gives its text back on Withdraw", async () => {
  const waits = { ...promptEvent("p"), clientId: "waits", delivery: "queued" };
  const app = await mount([{ type: "turn_started", turnId: "t", clientIds: [] }, waits]);
  try {
    await expect.element(page.getByText("Not read yet")).toBeVisible();
    const [last] = [...app.list.querySelectorAll(".ui-item")].slice(-1);
    expect(last?.textContent).toContain("Not read yet");
    app.store.setDraft({ text: "typed" });
    focusOn("Withdraw");
    await userEvent.keyboard("{Enter}");
    app.push({ type: "item_final", itemId: "p", delivery: "withdrawn" });
    await expect.element(box()).toHaveValue("p\n\ntyped");
    await expect.element(box()).toHaveFocus();
    expect(app.list.textContent).not.toContain("Not read yet");

    // Read before anyone took it back, it is an ordinary message.
    app.push({ ...waits, itemId: "q", clientId: "read" });
    await expect.element(button("Withdraw")).toBeVisible();
    focusOn("Withdraw");
    app.push({ type: "item_final", itemId: "q", delivery: "steered" });
    await expect.element(button("Withdraw")).not.toBeInTheDocument();
    await expect.poll(() => document.activeElement).not.toBe(document.body);
    expect(app.list.textContent).not.toContain("Not read yet");
  } finally {
    app.close();
  }
});

it("has one button for Send and Stop, and a double tap does only one of them", async () => {
  const app = await mount([]);
  try {
    app.store.setDraft({ text: "Hello" });
    await expect.element(button("Send")).toBeEnabled();
    focusOn("Send");
    await userEvent.keyboard("{Enter}");
    app.push({ type: "turn_started", turnId: "t", clientIds: ["local"] });
    await expect.poll(round).toEqual(["Stop"]);
    await expect.element(box()).toHaveFocus();
    await expect.element(button("Stop")).toHaveAttribute("aria-disabled", "true");
    focusOn("Stop");
    await userEvent.keyboard("{Enter}");
    app.ctx.scheduler.advance(499);
    await userEvent.keyboard("{Enter}");
    expect(ops(app)).toEqual(["local"]);
    // It takes effect on the next frame at the latest, and the keyboard is still on it.
    app.ctx.scheduler.advance(32);
    await expect.element(button("Stop")).not.toHaveAttribute("aria-disabled");
    await expect.element(button("Stop")).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(ops(app)).toEqual(["local", "interrupt"]);
    app.push(ending("t"));
    await expect.poll(round).toEqual(["Send"]);
    await expect.element(box()).toHaveFocus();
    app.store.setDraft({ text: "Back in the draft" });
    await expect.element(button("Send")).toHaveAttribute("aria-disabled", "true");
    app.ctx.scheduler.advance(499);
    await button("Send").click({ force: true });
    await box().click();
    await userEvent.keyboard("{Enter}");
    expect(ops(app)).toEqual(["local", "interrupt"]);
    await expect.element(box()).toHaveValue("Back in the draft");
    app.ctx.scheduler.advance(32);
    await expect.element(button("Send")).not.toHaveAttribute("aria-disabled");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => ops(app)).toHaveLength(3);
  } finally {
    app.close();
  }
});
