import type { CopyNamespace } from "@keel-kit/copy";
import { CopyProvider } from "@keel-kit/copy/react";
import { calibration } from "@keel-kit/motion";
import type { ThemeSet } from "@keel-kit/theme";
import * as U from "@keel-kit/ui-contracts";
import type {
  AccessibleNode,
  HarnessContext,
  PointerTrace,
  RenderedSpecimen,
  RendererHarness,
} from "@keel-kit/ui-contracts/testing/harness";
import { memoryPreferenceStore } from "@keel-kit/ui-contracts/testing/preference-store";
import { act, fireEvent, render } from "@testing-library/react";
import { computeAccessibleName, getRole } from "dom-accessibility-api";
import { type ReactNode } from "react";
import { createUi } from "../components.tsx";
import { specimen } from "../specimen.ts";

export interface WebHarness<R extends U.UiRegistry> extends RendererHarness<R> {
  renderApp(
    node: ReactNode,
    ctx: HarnessContext,
    options?: { provider?: boolean; namespaces?: readonly CopyNamespace[] },
  ): Promise<RenderedSpecimen>;
}
function tree(el: Element): AccessibleNode {
  const role = getRole(el),
    name = computeAccessibleName(el);
  const states = [
    "busy",
    "checked",
    "current",
    "disabled",
    "expanded",
    "pressed",
    "selected",
  ].filter(
    (s) => el.getAttribute("aria-" + s) === "true" || (s === "disabled" && el.matches(":disabled")),
  );
  const actions = states.includes("disabled")
    ? []
    : el.matches("button,a,input,select,textarea,[role=button]")
      ? ["press"]
      : [];
  return {
    role,
    name,
    states,
    actions,
    children: Array.from(el.children)
      .filter((x) => !x.matches("[hidden],[inert],[aria-hidden=true]"))
      .map(tree)
      .flatMap((n) => (n.role || n.name || n.states.length || n.actions.length ? [n] : n.children)),
  };
}
const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
export function webHarness<R extends U.UiRegistry>(o: {
  registry: R;
  themes: ThemeSet<string>;
}): WebHarness<R> {
  const ui = createUi(o.registry);
  async function mount(
    ctx: HarnessContext,
    id: U.PrimitiveId | "app",
    inputs: readonly object[],
    node?: ReactNode,
    provider = true,
    namespaces: readonly CopyNamespace[] = [],
  ): Promise<RenderedSpecimen> {
    const events: { name: string; payload?: unknown }[] = [];
    let highlighter: U.Highlighter | undefined;
    function Connect() {
      highlighter = ui.useAnchorActions();
      return null;
    }
    ctx.prefs.set({ scheme: ctx.mode, pointer: ctx.pointer });
    const store = memoryPreferenceStore({ theme: ctx.themeId, mode: ctx.mode });
    const props = inputs.map((input) => {
      const p: Record<string, unknown> = { ...input };
      if (id === "app") return p;
      if (id === "image" && typeof p.src === "string" && p.src.startsWith("https://example.com/"))
        delete p.src;
      for (const name of U.CONTRACTS[id].events) {
        const k = U.eventProp(id, name);
        if (name === "timeout") continue;
        const record = (payload?: unknown) =>
          events.push({
            name: name === "dismiss" && payload === "timeout" ? "timeout" : name,
            ...(payload === undefined ? {} : { payload }),
          });
        if (k === "action.onPress") {
          if (p.action && typeof p.action === "object")
            p.action = { ...p.action, onPress: () => record() };
          continue;
        }
        if (k in p || id === "sheet" || id === "press" || id === "row") p[k] = record;
      }
      return p;
    });
    const p = props[0] ?? {};
    const themes = selectedThemes();
    function selectedThemes() {
      const theme = o.themes.get(ctx.themeId);
      if (!theme) throw new Error("Unknown harness theme " + ctx.themeId);
      return { ...o.themes, themes: [theme] };
    }
    function view() {
      const body =
        id === "app"
          ? node
          : props.map((input, i) => (
              <div key={i} style={{ width: 360, height: 160 }}>
                {specimen(ui, id, input)}
              </div>
            ));
      return (
        <CopyProvider
          namespaces={namespaces}
          defaultLocale={ctx.formatter.locale}
          clock={ctx.clock}
        >
          {provider ? (
            <ui.UiProvider {...ctx} themes={themes} preferences={store}>
              <Connect />
              {body}
            </ui.UiProvider>
          ) : (
            body
          )}
        </CopyProvider>
      );
    }
    const result = render(view());
    await act(async () => {
      await Promise.resolve();
    });
    function root() {
      const el =
        id === "app"
          ? (result.container.querySelector(".ui-root") ?? result.container.firstElementChild)
          : document.querySelector<HTMLElement>('[data-ui="' + id + '"]:not([inert])');
      if (!(el instanceof HTMLElement)) throw new Error("No mounted " + id);
      return el;
    }
    function target(part?: string): HTMLElement {
      if (!part) return root();
      const sel = '[data-part="' + CSS.escape(part) + '"]';
      const el = root().querySelector<HTMLElement>(sel) ?? document.querySelector<HTMLElement>(sel);
      if (!el) throw new Error("No " + part + " on " + id);
      return el;
    }
    async function advance(ms: number) {
      await act(async () => {
        ctx.scheduler.advance(ms);
        await ctx.clock.advance(ms);
      });
    }
    async function pointer(t: PointerTrace, part?: string) {
      const el = target(part ?? (id === "row" ? "face" : id === "sheet" ? "handle" : undefined));
      let time = 0;
      for (const sample of t) {
        if (sample.t > time) await advance(sample.t - time);
        time = sample.t;
        fireEvent(
          el,
          new PointerEvent("pointer" + sample.type, {
            bubbles: true,
            cancelable: true,
            clientX: sample.x,
            clientY: sample.y,
            pointerId: 1,
            pointerType: "touch",
            buttons: sample.type === "up" ? 0 : 1,
          }),
        );
      }
    }
    async function key(k: string) {
      const el =
        document.activeElement === document.body ? root() : (document.activeElement ?? root());
      fireEvent.keyDown(el, { key: k });
      fireEvent.keyUp(el, { key: k });
    }
    async function drive(state: string) {
      const down = { type: "down", x: 0, y: 0, t: 0 } as const;
      if (state === "highlight" && p.anchor)
        highlighter?.highlight(U.anchorRef(String(Reflect.get(Object(p.anchor), "id"))), 500);
      if (state === "pressed" || state === "held") {
        await pointer([down]);
        if (state === "held") await advance(calibration.LONG_PRESS_MS + 1);
      }
      if (state === "focused") act(() => root().focus());
      if (state === "over") fireEvent.dragOver(root());
      if (state === "dismissing") await key("Escape");
      if (id === "notice" && state !== "entering") {
        await advance(20);
        if (state === "leaving") fireEvent.click(target("dismiss"));
      }
      if ((id === "image" || id === "document-frame") && state !== "loading")
        fireEvent(root(), new Event(state === "rest" ? "load" : "error"));
      if (id === "row" && ["armed", "leaving", "open"].includes(state)) {
        const x = state === "open" ? -112 : -310;
        await pointer([
          down,
          { type: "move", x: x / 2, y: 0, t: 100 },
          { type: "move", x, y: 0, t: 300 },
        ]);
        if (state !== "armed") {
          await pointer([{ type: "up", x, y: 0, t: 120 }]);
          await advance(1500);
        }
      }
      if (
        state === "dragging" ||
        state === "settling" ||
        (id === "sheet" && state === "minimized")
      ) {
        const y = state === "minimized" ? 310 : -80;
        await pointer([down, { type: "move", x: -80, y, t: 200 }]);
        if (state !== "dragging") await pointer([{ type: "up", x: -80, y, t: 150 }]);
      }
      if (state === "sticky" || (id === "bar" && state === "minimized")) {
        const page = document.createElement("main");
        page.className = "ui-page";
        page.style.height = "80px";
        page.append(Object.assign(document.createElement("div"), { style: "height:300px" }));
        result.container.append(page);
        page.scrollTop = 100;
        fireEvent.scroll(page);
      }
      if (id === "virtual-list") {
        const el = root();
        if (state === "pinned" && p.anchor === "start") {
          delete p.onStartReached;
          result.rerender(view());
        }
        el.scrollTop =
          state === "rest" ? 50 : state === "pinned" && p.anchor === "end" ? el.scrollHeight : 0;
        fireEvent.scroll(el);
      }
    }
    async function drift(operation: "append" | "prepend" | "repin" | "resize" | "resize-away") {
      const el = root(),
        items = p.items;
      if (!Array.isArray(items)) throw new Error("Expected list items");
      const scroll = async (n: number) => {
        el.scrollTop = n;
        fireEvent.scroll(el);
        await frame();
        await frame();
      };
      await frame();
      await frame();
      if (operation === "resize" || operation === "resize-away") {
        const away = operation === "resize-away";
        if (away) await scroll(el.scrollHeight / 2);
        const before = el.scrollTop;
        el.style.height = "96px";
        await frame();
        await frame();
        const change = away
          ? el.scrollTop - before
          : el.scrollHeight - el.scrollTop - el.clientHeight;
        el.style.height = "100%";
        await frame();
        await frame();
        return change;
      }
      if (operation === "prepend") {
        await scroll(el.scrollHeight / 2);
        const before = Array.from(el.querySelectorAll<HTMLElement>("[data-item-key]")).find(
          (row) => row.getBoundingClientRect().top >= el.getBoundingClientRect().top,
        );
        if (!before) throw new Error("No visible row");
        const y = before.getBoundingClientRect().top;
        p.items = ["older", ...items];
        result.rerender(view());
        await frame();
        await frame();
        const after = el.querySelector('[data-item-key="' + before.dataset.itemKey + '"]');
        if (!after) throw new Error("Lost visible row");
        return after.getBoundingClientRect().top - y;
      }
      if (operation === "repin") await scroll(el.scrollHeight);
      p.items = [...items, operation];
      result.rerender(view());
      await frame();
      await frame();
      return el.scrollHeight - el.scrollTop - el.clientHeight;
    }
    return {
      drive,
      drift,
      pointer,
      key,
      events: () => events,
      a11y: () => tree(root()),
      attributes(part) {
        return Object.fromEntries(Array.from(target(part).attributes, (a) => [a.name, a.value]));
      },
      box(part) {
        const rect = target(part).getBoundingClientRect();
        return { w: rect.width, h: rect.height };
      },
      async press(part) {
        const el = target(part ?? (id === "row" ? "face" : undefined));
        act(() => el.focus());
        fireEvent.click(el);
      },
      async outside() {
        const el = document.querySelector('[data-part="scrim"]') ?? document.body;
        fireEvent.pointerDown(el);
        fireEvent.click(el);
      },
      focused() {
        const el = document.activeElement;
        return el instanceof HTMLElement ? (el.dataset.part ?? el.dataset.ui ?? null) : null;
      },
      unmount() {
        result.unmount();
        result.container.remove();
      },
    };
  }
  return {
    platform: "web",
    render: (id, p, ctx) => mount(ctx, id, [p]),
    renderStack: (layers, ctx) => mount(ctx, "sheet", layers),
    renderApp: (node, ctx, options) =>
      mount(ctx, "app", [], node, options?.provider, options?.namespaces),
  };
}
