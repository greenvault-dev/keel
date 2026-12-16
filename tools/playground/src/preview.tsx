import { type AnySpecimen, SPECIMENS } from "@keel-kit/ui-contracts/specimens";
import { driveSpecimen, specimen } from "@keel-kit/ui-web/catalog";
import { useEffect, useReducer, useState } from "react";
import { Provider, ui } from "./ui.tsx";

export interface Scene {
  name: string;
  patch: Record<string, unknown>;
  theme: string;
  phone: boolean;
  dark: boolean;
  revision: number;
}
function report(text: string) {
  window.parent.postMessage({ text }, location.origin);
}
const advance = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));
function Player({ sample, patch }: { sample: AnySpecimen; patch: Scene["patch"] }) {
  const highlighter = ui.useAnchorActions();
  const [, refresh] = useReducer((n) => n + 1, 0);
  const [p] = useState(() => {
    const props: Record<string, unknown> = { ...sample.props, ...patch };
    if ("href" in props) props.href = "#";
    for (const k of Object.keys(props)) {
      if (!k.startsWith("on") || typeof props[k] !== "function") continue;
      props[k] = (value: unknown) => {
        report(
          k +
            (typeof value === "string" || typeof value === "boolean" ? " · " + String(value) : ""),
        );
        if (k === "onChange" || k === "onInput")
          props["checked" in props ? "checked" : "value"] = value;
        if (k === "onQuery") props.query = value;
        if (k === "onToggle") props["folded" in props ? "folded" : "pressed"] = value;
        if (k === "onDismiss" && "open" in props) props.open = false;
        refresh();
      };
    }
    return props;
  });
  const { id, state, how } = sample;
  useEffect(() => {
    let active = true;
    function root() {
      const el = document.querySelector<HTMLElement>('[data-ui="' + id + '"]');
      if (!el) throw Error("No mounted control");
      return el;
    }
    const target = (part: string) =>
      document.querySelector<HTMLElement>('[data-part="' + part + '"]') ?? root();
    async function run() {
      await advance(50);
      if (!active) return;
      if (how)
        await driveSpecimen(state, {
          id,
          p,
          container: root().closest<HTMLElement>(".stage") ?? document.body,
          highlighter,
          root,
          target,
          advance,
          refresh,
          focus: () => root().focus(),
          emit: (el, type) =>
            el.dispatchEvent(new Event(type, { bubbles: true, cancelable: true })),
          async key(key) {
            (document.activeElement ?? root()).dispatchEvent(
              new KeyboardEvent("keydown", { key, bubbles: true }),
            );
          },
          async pointer(trace) {
            const el = id === "sheet" ? target("handle") : id === "row" ? target("face") : root();
            let last = 0;
            for (const { type, t, x, y } of trace) {
              await advance(t - last);
              if (!active) return;
              last = t;
              el.dispatchEvent(
                new PointerEvent("pointer" + type, {
                  bubbles: true,
                  cancelable: true,
                  clientX: x,
                  clientY: y,
                  pointerId: 1,
                  pointerType: "touch",
                  buttons: type === "up" ? 0 : 1,
                }),
              );
            }
          },
        });
      if (!active) return;
      const node = document.querySelector<HTMLElement>('[data-ui="' + id + '"]');
      report(
        node
          ? "Rendered · " + (node.dataset.state ?? state)
          : "Closed · choose an open state to interact",
      );
    }
    void run().catch(() => report("Transient state · use the gesture described below"));
    return () => {
      active = false;
    };
  }, [id, state, how, highlighter, p]);
  return (
    <div
      className="stage"
      onClickCapture={(e) => {
        if (e.target instanceof Element && e.target.closest("a")) {
          e.preventDefault();
          report("Link · navigation contained");
        }
      }}
    >
      {specimen(ui, id, p)}
    </div>
  );
}
export function Preview() {
  const [scene, set] = useState<Scene>();
  useEffect(() => {
    function receive(e: MessageEvent<Scene>) {
      if (e.source === window.parent && e.origin === location.origin) set(e.data);
    }
    window.addEventListener("message", receive);
    window.parent.postMessage({ ready: true }, location.origin);
    return () => window.removeEventListener("message", receive);
  }, []);
  const sample = SPECIMENS.find((s) => s.name === scene?.name);
  if (!sample || !scene) return null;
  return (
    <Provider {...scene} key={scene.name + scene.revision + scene.theme + scene.dark + scene.phone}>
      <Player sample={sample} patch={scene.patch} />
    </Provider>
  );
}
