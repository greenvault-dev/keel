import {
  calibration,
  createVelocityTracker,
  detentOnRelease,
  runSpring,
  sheetDrag,
  sheetSettleSpring,
  springEasing,
} from "@keel-kit/motion";
import { detentFrame, detentTop, type SheetDetent } from "@keel-kit/motion/layout";
import * as U from "@keel-kit/ui-contracts";
import * as D from "@radix-ui/react-dialog";
import * as P from "@radix-ui/react-popover";
import { type JSX, type ReactNode, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { fixedBottom, usePart, useUi } from "./provider.tsx";

export function ShellFrame(p: U.ShellFrameProps<ReactNode>): JSX.Element {
  const { text, viewport } = useUi(),
    ref = useRef<HTMLElement>(null),
    modal = p.dockMode === "sheet",
    panel = p.dockMode === "panel",
    secondaryPage = panel && p.panelContent === "page",
    home = p.dockMode === "home",
    withNav = home && p.form === "desktop" && p.panelContent === "page";
  useLayoutEffect(() => {
    if (!modal) return undefined;
    const previous = document.activeElement;
    ref.current?.focus();
    return () => {
      if (previous instanceof HTMLElement) queueMicrotask(() => previous.focus());
    };
  }, [modal]);
  return (
    <div
      className="ui-shell"
      data-form={p.form}
      data-dock={p.dockMode}
      data-dock-side={panel && U.dockOnLeft(p) ? "left" : "right"}
      data-secondary={panel ? (p.panelContent ?? "dock") : undefined}
      data-home-nav={withNav}
      style={{ paddingBottom: Math.max(0, p.keyboardInset - viewport.keyboard) }}
    >
      <div className="ui-workspace" hidden={home && !withNav} inert={modal}>
        {p.nav}
        <div className="ui-main" style={{ width: secondaryPage ? p.dockWidth : undefined }}>
          {!home && !secondaryPage && p.header}
          {p.children}
        </div>
        {p.aside != null && <div className="ui-shell-aside">{p.aside}</div>}
      </div>
      {modal && <div className="ui-scrim" onClick={() => p.onDismiss?.()} />}
      <section
        ref={ref}
        className="ui-dock"
        data-ui="dock"
        tabIndex={-1}
        aria-label={text(p.dockTitle)}
        aria-modal={modal || undefined}
        role={modal ? "dialog" : "region"}
        hidden={p.dockMode === "hidden"}
        style={{
          width: panel && !secondaryPage ? p.dockWidth : undefined,
          bottom: modal
            ? p.keyboardInset
              ? fixedBottom(viewport, p.keyboardInset)
              : "var(--ui-viewport-bottom)"
            : undefined,
        }}
        onKeyDown={(e) => {
          if (modal && e.key === "Escape") p.onDismiss();
        }}
      >
        {(home || secondaryPage) && p.header}
        {modal && (
          <header className="ui-bar">
            <strong className="ui-grow">{text(p.dockTitle)}</strong>
            <button
              type="button"
              className="ui-control"
              aria-label="Close"
              data-part="close"
              onClick={() => p.onDismiss?.()}
            >
              ×
            </button>
          </header>
        )}
        {p.dock}
      </section>
    </div>
  );
}
export function Sheet(p: U.SheetProps<ReactNode>): JSX.Element {
  const {
      layer,
      layers,
      dismiss,
      text,
      scheduler,
      viewport,
      anchors,
      portal,
      paced,
      preview,
      prefs,
    } = useUi(),
    id = useId(),
    title = text(p.title),
    [phase, set] = useState("rest");
  const scrim = useRef<HTMLDivElement>(null),
    ref = useRef<HTMLDivElement>(null),
    from = useRef<number | null>(null),
    tracker = useRef(createVelocityTracker());
  const [size, resize] = useState(p.size ?? p.detents?.[0] ?? "fit");
  useLayoutEffect(() => {
    if (p.size) resize(p.size);
  }, [p.size, p.open]);
  const vp = {
    height: viewport.height,
    keyboard: viewport.keyboard,
    safeTop: viewport.safe.top,
    safeBottom: viewport.safe.bottom,
  };
  const detents = p.detents?.length ? p.detents : size === "fit" ? [] : [size];
  const positions = detents.map((d) => detentTop(d, vp));
  const y =
    size === "fit" ? viewport.height - (ref.current?.offsetHeight ?? 0) : detentTop(size, vp);
  // Keep the spring in viewport coordinates. A controlled detent change can arrive
  // on the same frame as release without shifting the running spring's origin.
  const geometry = useRef<(top: number) => void>(() => {});
  useLayoutEffect(() => {
    geometry.current = (top) => {
      const el = ref.current;
      if (!el) return;
      if (size === "fit") {
        Object.assign(el.style, {
          height: "",
          insetInline: "",
          bottom: "",
          borderEndStartRadius: "",
          borderEndEndRadius: "",
          transform: "translateY(" + (top - y) + "px)",
        });
        return;
      }
      const frame = detentFrame(
        top,
        {
          large: detentTop("large", vp),
          medium: detents.includes("medium") ? detentTop("medium", vp) : null,
        },
        vp,
      );
      if (scrim.current)
        scrim.current.style.opacity = "calc(var(--ui-scrim-opacity) * " + frame.scrim + ")";
      const radius = "min(var(--ui-radius-surface), " + frame.bottomRadius + "px)";
      Object.assign(el.style, {
        height: frame.height + "px",
        insetInline: frame.inset + "px",
        bottom: "calc(var(--ui-viewport-bottom) + " + frame.gap + "px)",
        borderEndStartRadius: radius,
        borderEndEndRadius: radius,
        transform: "translateY(" + frame.translate + "px)",
      });
    };
  });
  const spring = useMemo(
    () =>
      runSpring(
        scheduler,
        (x) => {
          geometry.current(x);
        },
        0,
      ),
    [scheduler],
  );
  const last = useRef<{ size: typeof size; y: number } | null>(null);
  function settle(to: number, velocity: number) {
    if (prefs.reducedMotion) {
      spring.jump(to);
      set("rest");
      return;
    }
    set("settling");
    spring.to(to, paced(sheetSettleSpring(spring.value, to)), {
      velocity,
      onRest: () => set("rest"),
    });
  }
  useLayoutEffect(() => {
    const previous = last.current;
    if (!p.open || !ref.current || ref.current.hidden) {
      last.current = null;
      from.current = null;
      return;
    }
    last.current = { size, y };
    if (!previous) {
      spring.jump(y);
      if (preview && !prefs.reducedMotion && size !== "fit") {
        spring.jump(viewport.height);
        settle(y, 0);
      }
    } else if (
      from.current === null &&
      (previous.y !== y || (prefs.reducedMotion && spring.running))
    ) {
      if (previous.size === size || size === "fit") {
        spring.jump(y);
        set("rest");
      } else if (spring.target !== y) settle(y, spring.velocity);
    }
    geometry.current(spring.value);
  });
  const prior = useRef<Element | null>(null);
  const active = U.topSheet(layers)?.id === id,
    first = U.sheetScrimOwner(layers)?.id === id;
  useLayoutEffect(() => {
    if (p.open)
      layer({
        type: "open",
        id,
        kind: p.kind,
        ...(p.rank !== undefined ? { rank: p.rank } : {}),
        ...(p.source ? { source: p.source } : {}),
        dismissible: p.dismissible !== false,
      });
  }, [id, p.open, p.kind, p.rank, p.dismissible, p.source, layer]);
  useLayoutEffect(() => {
    if (!p.open) return undefined;
    prior.current = document.activeElement;
    return () => {
      spring.stop();
      set("rest");
      layer({ type: "close", id });
      const previous = prior.current;
      if (!p.source && previous instanceof HTMLElement)
        queueMicrotask(() => {
          if (document.activeElement === document.body) previous.focus();
        });
    };
  }, [p.open, layer, id, spring]);
  useLayoutEffect(() => {
    dismiss.set(id, () => {
      set("dismissing");
      p.onDismiss?.();
    });
    return () => {
      dismiss.delete(id);
    };
  }, [id, dismiss, p]);
  useLayoutEffect(() => {
    if (active && p.initialFocus !== "none") {
      const el = ref.current;
      const control =
        p.initialFocus === "first"
          ? el?.querySelector<HTMLElement>(
              'button:not(:disabled),input,textarea,select,[tabindex="0"]',
            )
          : null;
      (control ?? el)?.focus({ preventScroll: true });
    }
  }, [active, p.initialFocus, portal]);
  const part = usePart("sheet", phase, undefined, "sheet");
  function release() {
    if (from.current === null) return;
    from.current = null;
    const position = spring.value,
      velocity = tracker.current.velocity(scheduler.now()).y;
    const { to } = detentOnRelease({
      position,
      velocity,
      detents: positions.length ? positions : [y],
      dismissAt: viewport.height,
      dismissible: p.dismissible !== false,
    });
    if (to === "dismiss") {
      if (p.onMinimizeChange && velocity < 500 && position < viewport.height) {
        set("minimized");
        spring.jump(viewport.height - 50);
        p.onMinimizeChange(true);
      } else layer({ type: "request", id });
      return;
    }
    const d: SheetDetent | undefined = detents[positions.indexOf(to)];
    if (d) {
      resize(d);
      p.onDetent?.(d);
    }
    settle(to, velocity);
  }
  if (!p.open || (preview && !portal)) return <div {...part} hidden />;
  return (
    <D.Root open modal={false}>
      <D.Portal container={portal}>
        {first && p.kind !== "standalone" && (
          <div
            ref={scrim}
            className="ui-scrim"
            data-part="scrim"
            onClick={() => layer({ type: "scrim" })}
          />
        )}
        <D.Content
          {...part}
          ref={(el) => {
            ref.current = el;
            part.ref(el);
          }}
          id={id}
          role={p.kind === "confirm" ? "alertdialog" : "dialog"}
          aria-describedby={undefined}
          aria-modal={active && !preview}
          inert={!active}
          tabIndex={-1}
          data-kind={p.kind}
          data-readable={p.readable}
          data-size={size}
          style={{
            zIndex: 101 + layers.layers.findIndex((l) => l.id === id),
          }}
          onOpenAutoFocus={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            if (!preview && p.source && !U.topSheet(layers)) anchors.get(p.source.id)?.focus();
          }}
          onEscapeKeyDown={(e) => e.preventDefault()}
          onInteractOutside={(e) => e.preventDefault()}
        >
          <div
            className="ui-handle"
            data-part="handle"
            onPointerDown={(e) => {
              if (!active) return;
              const offset = spring.value - y;
              spring.stop();
              if (e.nativeEvent.isTrusted) e.currentTarget.setPointerCapture(e.pointerId);
              if (phase === "minimized") {
                p.onMinimizeChange?.(false);
                spring.jump(y);
                set("rest");
              }
              from.current = e.clientY - (phase === "minimized" ? 0 : offset);
              tracker.current.reset();
              tracker.current.add(0, e.clientY, scheduler.now());
            }}
            onPointerMove={(e) => {
              if (from.current === null) return;
              tracker.current.add(0, e.clientY, scheduler.now());
              set("dragging");
              spring.jump(
                sheetDrag({
                  start: y,
                  delta: e.clientY - from.current,
                  detents: positions,
                  dimension: viewport.height,
                }),
              );
            }}
            onPointerUp={release}
            onPointerCancel={() => {
              from.current = null;
              settle(y, 0);
            }}
          >
            <D.Title className="ui-title">{title}</D.Title>
          </div>
          {p.children}
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}
export function Popover(p: U.PopoverProps<ReactNode>): JSX.Element {
  const { anchors, text, portal, prefs, paced, preview } = useUi(),
    part = usePart("popover", p.open ? "open" : "closed", undefined, "popover");
  const [content, mount] = useState<HTMLDivElement | null>(null);
  const [response, damping] = paced(calibration.SPRINGS.lensOut);
  useLayoutEffect(() => {
    if (!content || prefs.reducedMotion) return undefined;
    const { durationMs, easing } = springEasing([response, damping]);
    const a = content.animate(
      [
        { scale: "0.95", opacity: 0 },
        { scale: "1", opacity: 1 },
      ],
      { duration: durationMs, easing },
    );
    return () => a.cancel();
  }, [content, prefs.reducedMotion, response, damping]);
  useLayoutEffect(() => {
    if (!preview || !content || !portal) return;
    const anchor = anchors.get(p.anchor.id);
    const bounds = portal.getBoundingClientRect();
    const rect = anchor?.getBoundingClientRect();
    if (rect && (rect.top < bounds.top || rect.bottom > bounds.bottom))
      anchor?.scrollIntoView({ block: "nearest" });
  }, [content, portal, preview, anchors, p.anchor.id]);
  const virtualRef = useMemo(
    () => ({
      current: {
        getBoundingClientRect: () =>
          anchors.get(p.anchor.id)?.getBoundingClientRect() ?? new DOMRect(),
      },
    }),
    [anchors, p.anchor],
  );
  return p.open && (!preview || portal) ? (
    <P.Root
      open
      onOpenChange={(open) => {
        if (!open) p.onDismiss();
      }}
    >
      <P.Anchor virtualRef={virtualRef} />
      <P.Portal container={portal}>
        <P.Content
          {...part}
          ref={(node) => {
            mount(node);
            part.ref(node);
          }}
          aria-label={text(p.label)}
          collisionBoundary={preview && portal ? portal : []}
          updatePositionStrategy={preview ? "always" : "optimized"}
          onEscapeKeyDown={(e) => {
            if (portal && !portal.contains(e.target instanceof Node ? e.target : null))
              e.preventDefault();
          }}
          onInteractOutside={(e) => {
            if (
              preview &&
              e.target instanceof Element &&
              e.target.closest(".ui-scoped") !== portal?.closest(".ui-scoped")
            )
              e.preventDefault();
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            if (
              document.activeElement === document.body ||
              content?.contains(document.activeElement)
            )
              anchors.get(p.anchor.id)?.focus();
          }}
          align={p.align ?? "center"}
          side={p.placement === "above" ? "top" : p.placement === "beside" ? "right" : "bottom"}
        >
          {p.children}
        </P.Content>
      </P.Portal>
    </P.Root>
  ) : (
    <div {...part} hidden />
  );
}
export function Drawer(p: U.DrawerProps<ReactNode>): JSX.Element {
  const { portal } = useUi();
  const { text } = useUi(),
    [delta, set] = useState(0),
    start = useRef<number | null>(null),
    part = usePart("drawer", !p.open ? "closed" : delta ? "dragging" : "open", undefined, "drawer");
  return p.open ? (
    <D.Root
      open
      onOpenChange={(v) => {
        if (!v) p.onDismiss();
      }}
    >
      <D.Portal container={portal}>
        <D.Overlay className="ui-scrim" />
        <D.Content
          {...part}
          aria-describedby={undefined}
          data-edge={p.edge ?? "start"}
          style={{ transform: "translateX(" + delta + "px)" }}
          onPointerDown={(e) => {
            start.current = e.clientX;
          }}
          onPointerMove={(e) => {
            if (start.current !== null) set(e.clientX - start.current);
          }}
          onPointerUp={(e) => {
            if ((p.edge === "end" ? delta : -delta) > e.currentTarget.offsetWidth / 3)
              p.onDismiss();
            set(0);
            start.current = null;
          }}
          onPointerCancel={() => {
            set(0);
            start.current = null;
          }}
        >
          <header className="ui-bar">
            <D.Title className="ui-title ui-grow">{text(p.label)}</D.Title>
            {p.trailing}
          </header>
          {p.children}
        </D.Content>
      </D.Portal>
    </D.Root>
  ) : (
    <div {...part} hidden />
  );
}
