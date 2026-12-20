import { type AnySpecimen, SAMPLE_REGISTRY } from "@keel-kit/ui-contracts/specimens";
import { type JSX, useEffect, useReducer, useRef, useState } from "react";
import { createUi } from "./components.tsx";
import { driveSpecimen } from "./drive.ts";
import { specimen } from "./specimen.ts";

const ui = createUi(SAMPLE_REGISTRY);
function ignore() {}
const advance = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));
export function SpecimenPlayer({
  sample,
  patch = {},
  report = ignore,
}: {
  sample: AnySpecimen;
  patch?: Record<string, unknown>;
  report?: (message: string) => void;
}): JSX.Element {
  const stage = useRef<HTMLDivElement>(null);
  const highlighter = ui.useAnchorActions();
  const [instance, replace] = useReducer((n) => n + 1, 0);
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
        if (
          sample.id === "row" &&
          k === "onAction" &&
          Object.entries(SAMPLE_REGISTRY.actions).some(
            ([key, action]) => key === value && action.commit === "remove",
          )
        )
          replace();
        else refresh();
      };
    }
    return props;
  });
  const { id, state, how } = sample;
  useEffect(() => {
    let active = true;
    function mounted() {
      const selector = '[data-ui="' + id + '"]';
      return (
        stage.current?.querySelector<HTMLElement>(selector + ":not([hidden])") ??
        document.querySelector<HTMLElement>(selector + ':is([role="dialog"], [role="alertdialog"])')
      );
    }
    function root() {
      const el = mounted();
      if (!el) throw Error("No mounted control");
      return el;
    }
    const target = (part: string) =>
      stage.current?.querySelector<HTMLElement>('[data-part="' + part + '"]') ?? root();
    async function run() {
      await advance(50);
      if (!active) return;
      if (how)
        await driveSpecimen(state, {
          id,
          p,
          container: stage.current ?? root(),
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
      const node = mounted();
      report(
        node
          ? "Rendered · " + (id === "sheet" && !how ? "open" : (node.dataset.state ?? state))
          : "Closed · choose an open state to interact",
      );
    }
    void run().catch(() => report("Transient state · use the gesture described below"));
    return () => {
      active = false;
    };
  }, [id, state, how, highlighter, p, report]);
  return (
    <div
      className="ui-specimen-player"
      key={instance}
      ref={stage}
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
