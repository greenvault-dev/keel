import { autoUpdate, flip, shift, useFloating } from "@floating-ui/react-dom";
import {
  createVelocityTracker,
  detentOnRelease,
  runSpring,
  sheetDrag,
  sheetSettleSpring,
} from "@keel-kit/motion";
import { detentFrame, detentTop, type SheetDetent } from "@keel-kit/motion/layout";
import * as U from "@keel-kit/ui-contracts";
import * as D from "@radix-ui/react-dialog";
import * as M from "@radix-ui/react-dropdown-menu";
import * as P from "@radix-ui/react-popover";
import { type JSX, type ReactNode, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { fixedBottom, usePart, useUi } from "./provider.tsx";

export function ShellFrame(p: U.ShellFrameProps<ReactNode>): JSX.Element {
  const { text, viewport } = useUi(),
    ref = useRef<HTMLElement>(null),
    modal = p.dockMode === "sheet";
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
      style={{ paddingBottom: Math.max(0, p.keyboardInset - viewport.keyboard) }}
    >
      <div className="ui-workspace" hidden={p.dockMode === "home"} inert={modal}>
        {p.nav}
        <div className="ui-main">
          {p.header}
          {p.children}
        </div>
        {p.aside}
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
          width: p.dockMode === "panel" ? p.dockWidth : undefined,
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
        {p.dockMode === "home" && p.header}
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
  const { layer, layers, dismiss, text, scheduler, viewport, anchors, portal, pace, theme, prefs } =
      useUi(),
    id = useId(),
    title = text(p.title),
    [phase, set] = useState("rest");
  const ref = useRef<HTMLDivElement>(null),
    from = useRef<number | null>(null),
    tracker = useRef(createVelocityTracker());
  const [size, resize] = useState(p.size ?? p.detents?.[0] ?? "fit");
  useLayoutEffect(() => {
    if (p.size) resize(p.size);
  }, [p.size]);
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
  const geometry = useRef<(offset: number) => void>(() => {});
  useLayoutEffect(() => {
    geometry.current = (offset) => {
      const el = ref.current;
      if (!el) return;
      if (size === "fit") {
        el.style.transform = "translateY(" + offset + "px)";
        return;
      }
      const frame = detentFrame(
        y + offset,
        {
          large: detentTop("large", vp),
          medium: detents.includes("medium") ? detentTop("medium", vp) : null,
        },
        vp,
      );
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
  useLayoutEffect(() => {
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
    set("rest");
    return () => {
      spring.stop();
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
      (control ?? el)?.focus();
    }
  }, [active, p.initialFocus]);
  const part = usePart("sheet", phase, undefined, "sheet");
  function release() {
    if (from.current === null) return;
    from.current = null;
    const position = y + spring.value,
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
        spring.jump(viewport.height - y - 50);
        p.onMinimizeChange(true);
      } else layer({ type: "request", id });
      return;
    }
    const d: SheetDetent | undefined = detents[positions.indexOf(to)];
    set("settling");
    if (d) p.onDetent?.(d);
    if (prefs.reducedMotion) {
      if (d) resize(d);
      spring.jump(0);
      set("rest");
      return;
    }
    const [response, damping] = sheetSettleSpring(position, to);
    spring.to(to - y, [response * pace, theme.tokens.duration === "calm" ? 1 : damping], {
      velocity,
      onRest() {
        if (d) resize(d);
        spring.jump(0);
        set("rest");
      },
    });
  }
  if (!p.open) return <div {...part} hidden />;
  return (
    <D.Root open modal={false}>
      <D.Portal container={portal}>
        {first && p.kind !== "standalone" && (
          <div className="ui-scrim" data-part="scrim" onClick={() => layer({ type: "scrim" })} />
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
          aria-modal={active}
          inert={!active}
          tabIndex={-1}
          data-kind={p.kind}
          data-size={size}
          style={{
            zIndex: 101 + layers.layers.findIndex((l) => l.id === id),
            height: size === "fit" ? undefined : viewport.height - y,
          }}
          onOpenAutoFocus={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            if (p.source && !U.topSheet(layers)) anchors.get(p.source.id)?.focus();
          }}
          onEscapeKeyDown={(e) => e.preventDefault()}
          onInteractOutside={(e) => e.preventDefault()}
        >
          <div
            className="ui-handle"
            data-part="handle"
            onPointerDown={(e) => {
              if (!active) return;
              const offset = spring.value;
              spring.stop();
              if (e.nativeEvent.isTrusted) e.currentTarget.setPointerCapture(e.pointerId);
              if (phase === "minimized") {
                p.onMinimizeChange?.(false);
                spring.jump(0);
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
                }) - y,
              );
            }}
            onPointerUp={release}
            onPointerCancel={() => {
              from.current = null;
              spring.jump(0);
              set("rest");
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
type Icons = { icon(id?: string): ReactNode };
export function Menu<R extends U.UiRegistry>(p: U.MenuProps<R> & Icons): JSX.Element {
  const { text } = useUi();
  return (
    <M.Root
      open
      modal={false}
      onOpenChange={(open) => {
        if (!open) p.onDismiss?.();
      }}
    >
      <M.Content {...usePart("menu", "rest", undefined, "menu")} aria-label={text(p.label)}>
        {p.items.map((o) => (
          <M.Group key={o.id}>
            {o.section && <M.Label className="ui-muted">{text(o.section)}</M.Label>}
            <M.Item
              className="ui-command"
              data-part={o.id}
              data-tone={o.danger ? "danger" : undefined}
              disabled={!!o.disabled}
              onSelect={() => p.onSelect(o.id)}
            >
              {p.icon(o.icon)}
              {text(o.label)}
              {o.checked ? " ✓" : ""}
            </M.Item>
          </M.Group>
        ))}
      </M.Content>
    </M.Root>
  );
}
export function Popover(p: U.PopoverProps<ReactNode>): JSX.Element {
  const { anchors, text, portal, prefs, fast } = useUi(),
    part = usePart("popover", p.open ? "open" : "closed", undefined, "popover");
  const content = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (!p.open || prefs.reducedMotion) return undefined;
    const a = content.current?.animate(
      [
        { scale: "0.95", opacity: 0 },
        { scale: "1", opacity: 1 },
      ],
      { duration: fast, easing: "ease-out" },
    );
    return () => a?.cancel();
  }, [p.open, prefs.reducedMotion, fast, portal]);
  const virtualRef = useMemo(
    () => ({
      current: {
        getBoundingClientRect: () =>
          anchors.get(p.anchor.id)?.getBoundingClientRect() ?? new DOMRect(),
      },
    }),
    [anchors, p.anchor],
  );
  return p.open ? (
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
            content.current = node;
            part.ref(node);
          }}
          aria-label={text(p.label)}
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
export function Peek<R extends U.UiRegistry>(p: U.PeekProps<R, ReactNode> & Icons): JSX.Element {
  const { portal } = useUi();
  const { text, form, anchors } = useUi(),
    phone = form === "phone",
    part = usePart("peek", !p.open ? "closed" : phone ? "sheeted" : "open", undefined, "peek");
  const { refs, floatingStyles } = useFloating({
    strategy: "fixed",
    middleware: [flip(), shift()],
    whileElementsMounted: autoUpdate,
  });
  useLayoutEffect(() => {
    refs.setReference(anchors.get(p.anchor.id) ?? null);
  }, [refs, anchors, p.anchor, p.open]);
  useLayoutEffect(() => {
    if (!p.open) return undefined;
    const away = (e: PointerEvent) => {
      if (e.target instanceof Node && !refs.floating.current?.contains(e.target)) p.onDismiss();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") p.onDismiss();
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", key);
    };
  }, [refs, p]);
  return p.open ? (
    createPortal(
      <div
        {...part}
        ref={(el) => {
          refs.setFloating(el);
          part.ref(el);
        }}
        style={phone ? undefined : floatingStyles}
        role="dialog"
        aria-label={text(p.label)}
      >
        {p.preview}
        {p.items && (
          <Menu
            label={p.label}
            items={p.items}
            icon={(id) => p.icon(id)}
            onSelect={(id) => p.onSelect?.(id)}
          />
        )}
      </div>,
      portal ?? document.body,
    )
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
          <D.Title className="ui-title">{text(p.label)}</D.Title>
          {p.children}
        </D.Content>
      </D.Portal>
    </D.Root>
  ) : (
    <div {...part} hidden />
  );
}
