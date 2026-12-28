import { chatCopy, createChatStore } from "@keel-kit/chat-state";
import { memoryChatTransport } from "@keel-kit/chat-state/testing/chat-transport";
import { type Contract, defineContract, runContract, type VitestApi } from "@keel-kit/contract-kit";
import type { CopyNamespace } from "@keel-kit/copy";
import type { LogRow } from "@keel-kit/event-log/feed";
import { memoryLogFeed } from "@keel-kit/event-log/testing/log-feed";
import { createReloadHolds } from "@keel-kit/installable";
import { type SendKey } from "@keel-kit/ui-contracts";
import type {
  HarnessContext,
  RenderedSpecimen,
  RendererHarness,
} from "@keel-kit/ui-contracts/testing/harness";
import { createElement, type ReactNode } from "react";
import { type ChatRegistry, type ChatUiOptions, createChatUi } from "./index.ts";
import { word } from "./shared.ts";

export interface ChatHarness<R extends ChatRegistry> extends RendererHarness<R> {
  renderApp(
    node: ReactNode,
    context: HarnessContext,
    options: { namespaces: readonly CopyNamespace[] },
  ): Promise<RenderedSpecimen>;
}
export interface ChatSuiteOptions<R extends ChatRegistry>
  extends Pick<ChatUiOptions<R>, "content" | "ui" | "speakerFor"> {
  registry: R;
  contexts(): readonly HarnessContext[];
}
export function chatUiContract<R extends ChatRegistry>(
  o: ChatSuiteOptions<R>,
): Contract<ChatHarness<R>> {
  function setup(ctx: HarnessContext, sendKey: SendKey = "return") {
    const feed = memoryLogFeed<LogRow["body"]>();
    const transport = memoryChatTransport(),
      holds = createReloadHolds();
    const store = createChatStore({
      feed,
      transport,
      clock: ctx.clock,
      ids: { next: () => "first" },
      key: "thread",
      meta: () => ({}),
    });
    feed.phase("live");
    const surface = createChatUi({
      ...o,
      holds,
      scheduler: ctx.scheduler,
      chainCollapse: { afterSteps: 2 },
    });
    const composer = { sendKey, images: false, placeholder: word("draft") };
    return {
      feed,
      store,
      holds,
      transport,
      async mount(h: ChatHarness<R>) {
        let focus: ((prefill?: string) => void) | undefined;
        const view = await h.renderApp(
          createElement(surface.Chat, {
            store,
            composer,
            attachComposer(handle) {
              focus = handle.focus;
              return () => {
                focus = undefined;
              };
            },
          }),
          ctx,
          { namespaces: [chatCopy] },
        );
        return { view, focus: (s?: string) => focus?.(s) };
      },
    };
  }
  return defineContract<ChatHarness<R>>("chat-ui", [
    {
      name: "keeps the same accessible conversation and offered choices across themes",
      async run(h, c) {
        let tree: unknown;
        const contexts = o.contexts();
        c.equal(contexts.length > 1, true);
        for (const ctx of contexts) {
          const app = setup(ctx);
          app.feed.push([
            {
              seq: 1,
              v: 1,
              at: 0,
              body: {
                type: "request_open",
                request: {
                  kind: "permission",
                  requestKey: "access",
                  offered: ["deny", "allow_once"],
                },
              },
            },
          ]);
          // A live request waits a moment for an answer from the policy.
          await ctx.clock.advance(1000);
          const { view } = await app.mount(h);
          try {
            const current = view.a11y();
            const snapshot = JSON.stringify(current);
            c.equal(snapshot.includes("Allow once"), true);
            c.equal(snapshot.includes("Allow for session"), false);
            if (tree) c.equal(current, tree);
            tree = current;
          } finally {
            view.unmount();
            app.store.dispose();
          }
        }
      },
    },
    {
      name: "retains Return for paragraphs on touch and in modifier mode",
      async run(h, c) {
        const ctx = o.contexts()[0];
        if (!ctx) throw Error("Missing renderer context");
        for (const pointer of ["coarse", "fine"] as const) {
          const app = setup({ ...ctx, pointer }, pointer === "coarse" ? "return" : "mod-return");
          app.store.setDraft({ text: "First line" });
          const { view, focus } = await app.mount(h);
          try {
            focus();
            await view.key("Enter");
            c.equal(app.transport.requests, []);
          } finally {
            view.unmount();
            app.store.dispose();
          }
        }
      },
    },
    {
      name: "holds a working turn and interrupts it from the composer",
      async run(h, c) {
        const ctx = o.contexts()[0];
        if (!ctx) throw Error("Missing renderer context");
        const app = setup(ctx);
        app.feed.push([
          { seq: 1, v: 1, at: 0, body: { type: "turn_started", turnId: "turn", clientIds: [] } },
        ]);
        const { view } = await app.mount(h);
        c.onCleanup(() => {
          view.unmount();
          app.store.dispose();
        });
        c.equal(app.holds.reasons().length, 1);
        await view.press("stop");
        c.equal(app.transport.requests[0]?.command.op, "interrupt");
      },
    },
    {
      name: "attaches the actual draft, keeps it through focus and sends it on Return",
      async run(h, c) {
        const ctx = o.contexts()[0];
        if (!ctx) throw Error("Missing renderer context");
        const app = setup(ctx);
        app.store.setDraft({ text: "Saved" });
        const { view, focus } = await app.mount(h);
        c.onCleanup(() => {
          view.unmount();
          app.store.dispose();
        });
        c.equal(app.holds.reasons().length, 1);
        focus();
        c.equal(view.focused(), "draft");
        await view.key("Enter");
        c.equal(app.transport.requests[0]?.command.op, "send");
        focus("Next");
        c.equal(app.store.getState().draft.text, "Next");
      },
    },
  ]);
}
export function describeChatUiConformance<R extends ChatRegistry>(
  make: () => ChatHarness<R>,
  api: VitestApi,
  o: ChatSuiteOptions<R>,
): void {
  runContract(chatUiContract(o), make, api);
}
