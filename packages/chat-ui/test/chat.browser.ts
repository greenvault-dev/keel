// oxlint-disable-next-line import/no-unassigned-import -- exercise the renderer with its styles
import "@keel-kit/ui-web/styles.css";
import { askProductFold, chatCopy, createChatStore, TransportFailures } from "@keel-kit/chat-state";
import { memoryChatTransport } from "@keel-kit/chat-state/testing/chat-transport";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { createFormatter, msg } from "@keel-kit/copy";
import type { LogRow } from "@keel-kit/event-log/feed";
import { memoryLogFeed } from "@keel-kit/event-log/testing/log-feed";
import { createHarnessFakes } from "@keel-kit/ui-conformance";
import type { ReadingPositionProps } from "@keel-kit/ui-contracts";
import { SAMPLE_REGISTRY as base } from "@keel-kit/ui-contracts/specimens";
import { createUi } from "@keel-kit/ui-web";
import { harnessThemes as themes, webHarness } from "@keel-kit/ui-web/testing/harness";
import { createElement as h } from "react";
import { expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { createChatUi } from "../src/index.ts";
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

async function mount(
  initial: LogRow["body"][],
  reject = false,
  reading: ReadingPositionProps = {},
) {
  const ctx = context(),
    feed = memoryLogFeed<LogRow["body"]>(),
    transport = memoryChatTransport(
      reject ? [{ ok: false, error: TransportFailures.make("rejected", "Closed") }] : [],
    );
  const store = createChatStore({
    feed,
    clock: ctx.clock,
    transport,
    meta: () => ({}),
    key: "chat",
    ids: { next: () => "local" },
    rows: {
      products: [
        askProductFold,
        { prefix: "proposal.", key: () => "draft", fold: (_, r) => r.body, standsInFor: () => "r" },
      ],
    },
  });
  const chat = createChatUi({
    ...options,
    scheduler: ctx.scheduler,
    chainCollapse: { afterSteps: 3 },
    products: { "proposal.": () => plain({ text: "Review changes" }) },
  });
  let seq = 0;
  function push(...events: LogRow["body"][]) {
    feed.push(events.map((body) => ({ seq: ++seq, at: 1, v: 1, body })));
  }
  feed.phase("live");
  push(...initial);
  const spec = await make().renderApp(
    h(chat.Chat, {
      store,
      ...reading,
      composer: { images: false, placeholder: msg(chatCopy, "draft") },
    }),
    ctx,
    { namespaces: [chatCopy] },
  );
  const list = document.querySelector<HTMLElement>(".ui-virtual-list");
  if (!list) throw Error("Missing transcript");
  list.style.flex = "none";
  list.style.height = "380px";
  await expect.poll(() => list.querySelectorAll(".ui-item").length).toBeGreaterThan(0);
  return {
    ctx,
    store,
    feed,
    list,
    push,
    transport,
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

it.each(["failed", "queued", "withdrawn"] as const)(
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
      const [prompt, status] = app.list.querySelectorAll(".ui-message .ui-text");
      if (!prompt || !status) throw Error("Missing prompt or delivery status");
      expect(status.getBoundingClientRect().top).toBeGreaterThan(
        prompt.getBoundingClientRect().bottom,
      );
    } finally {
      app.close();
    }
  },
);
function press(label: string) {
  const button = Array.from(document.querySelectorAll("button")).find(
    (b) => b.textContent === label,
  );
  if (!button) throw Error("No control: " + label);
  button.click();
}
const permission = {
  type: "request_open",
  request: { kind: "permission", requestKey: "r", offered: ["deny", "allow_once"] },
};
it("collects denial feedback and keeps the decision open on rejection", async () => {
  const app = await mount([permission], true);
  try {
    const field = app.list.querySelector("textarea");
    if (!field) throw Error("Missing feedback");
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
      field,
      "Wait",
    );
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
    press("Deny");
    await expect.poll(() => app.list.textContent).toContain("Request declined");
    expect(app.transport.requests[0]?.command).toMatchObject({
      op: "respond",
      decision: { kind: "deny", message: "Wait" },
    });
    expect(app.list.querySelector("textarea")?.value).toBe("Wait");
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
    expect(first?.textContent).toBe("Needs your input");
    press('Call "lookup"');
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
    const first = app.list.querySelector(".ui-card button");
    press('Call "lookup"');
    await expect
      .poll(() => app.list.querySelector(".ui-card .ui-card button")?.getAttribute("aria-expanded"))
      .toBe("true");
    app.push({ ...tool, itemId: "two" });
    await expect.poll(() => app.list.querySelectorAll(".ui-card").length).toBe(3);
    expect(app.list.querySelector(".ui-card button")).toBe(first);
    expect(app.list.querySelector(".ui-card .ui-card button")?.getAttribute("aria-expanded")).toBe(
      "true",
    );
  } finally {
    app.close();
  }
});

it("shows the action and scope before opening redacted details", async () => {
  const app = await mount([
    {
      ...permission,
      request: {
        ...permission.request,
        title: "Only reading",
        tool: {
          name: "save",
          family: "write",
          input: { path: "log.md", overwrite: true, password: "hidden" },
        },
      },
    },
  ]);
  try {
    expect(app.list.textContent).toContain("log.md");
    expect(app.list.textContent).toContain("overwrite");
    expect(app.list.textContent).not.toContain("Only reading");
    expect(app.list.querySelector("textarea")).toBeNull();
    press("Details");
    await expect.poll(() => app.list.querySelector("textarea")).toBeTruthy();
    press("Input (redacted)");
    await expect.poll(() => app.list.querySelector(".ui-code")).toBeTruthy();
    expect(app.list.textContent).toContain("[redacted]");
    expect(app.list.textContent).not.toContain("hidden");
  } finally {
    app.close();
  }
});

it("calls an input redacted only when it is", async () => {
  const tool = { name: "save", family: "write", input: { path: "log.md" } };
  const app = await mount([{ ...permission, request: { ...permission.request, tool } }]);
  try {
    press("Details");
    await expect.element(page.getByRole("button", { name: "Input", exact: true })).toBeVisible();
  } finally {
    app.close();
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
    await expect.element(page.getByLabelText("Feedback for denial (optional)")).toBeVisible();
    expect(app.list.textContent).not.toContain("Details");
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
      Array.from(app.list.querySelectorAll(".ui-card"), (card) =>
        Array.from(card.querySelectorAll(".ui-text"), (line) => line.textContent),
      );
    await expect
      .poll(cards)
      .toEqual([
        ["Answered", "Allowed once"],
        ["Answered", "Allowed by the new mode"],
        ["Answered", "Denied by the new mode"],
        ["Request expired", "Denied"],
        ["1. Change the line", "Answered", "Carried out"],
        ["Cancelled"],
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
