import { autoUpdate, flip, shift, useFloating } from "@floating-ui/react-dom";
import { BASE_ICONS } from "@keel-kit/icons";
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
import * as M from "@radix-ui/react-dropdown-menu";
import * as P from "@radix-ui/react-popover";
import {
  Fragment,
  type JSX,
  type ReactNode,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Glyph } from "./glyph.tsx";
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
  // Portal content has a measurable height only after mount.
  const restingTop = () =>
    size === "fit" ? viewport.height - (ref.current?.offsetHeight ?? 0) : detentTop(size, vp);
  // Keep the spring in viewport coordinates. A controlled detent change can arrive
  // on the same frame as release without shifting the running spring's origin.
  const geometry = useRef<(top: number) => void>(() => {});
  useLayoutEffect(() => {
    const y = restingTop();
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
          // The portal can gain height before paint. Resolve the distance from
          // the bottom against the live box, and let content size itself at rest.
          transform:
            top === y
              ? "translateY(0px)"
              : "translateY(calc(100% + " + (top - viewport.height) + "px))",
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
    const y = restingTop();
    last.current = { size, y };
    if (!previous) {
      spring.jump(y);
      if ((preview || size === "fit") && !prefs.reducedMotion) {
        spring.jump(viewport.height);
        settle(y, 0);
      }
    } else if (
      from.current === null &&
      (previous.y !== y || (prefs.reducedMotion && spring.running))
    ) {
      if (size === "fit" && spring.running && !prefs.reducedMotion) {
        // Portal styles can change the measured height during entry.
        settle(y, spring.velocity);
      } else if (previous.size === size || size === "fit") {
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
      detents: positions.length ? positions : [restingTop()],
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
              const y = restingTop();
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
                  start: restingTop(),
                  delta: e.clientY - from.current,
                  detents: positions,
                  dimension: viewport.height,
                }),
              );
            }}
            onPointerUp={release}
            onPointerCancel={() => {
              from.current = null;
              settle(restingTop(), 0);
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
  const { text, portal } = useUi(),
    id = useId(),
    [open, setOpen] = useState(false);
  const opener = usePart("button", "rest"),
    choices = p.value !== undefined,
    marks = choices || p.items.some((o) => o.checked !== undefined);
  const items = p.items.map((o, i) => {
    const checked = choices ? o.id === p.value : o.checked;
    const props = {
      className: "ui-command",
      "data-part": o.id,
      "data-tone": o.danger ? "danger" : undefined,
      disabled: !!o.disabled,
      textValue: text(o.label),
      onSelect: () => p.onSelect(o.id),
      // The second line describes the item. As part of its name it would be read out on every arrow key.
      ...(o.hint && { "aria-labelledby": id + i, "aria-describedby": id + i + "hint" }),
    };
    const face = (
      <>
        {marks && (
          <span className="ui-command-mark">
            {checked && <Glyph icon={BASE_ICONS.check} px={16} />}
          </span>
        )}
        {p.icon(o.icon)}
        <span className="ui-command-text">
          <span id={id + i}>{text(o.label)}</span>
          {o.hint && (
            <span id={id + i + "hint"} className="ui-muted">
              {text(o.hint)}
            </span>
          )}
        </span>
      </>
    );
    const item = choices ? (
      <M.RadioItem {...props} value={o.id}>
        {face}
      </M.RadioItem>
    ) : checked === undefined ? (
      <M.Item {...props}>{face}</M.Item>
    ) : (
      <M.CheckboxItem {...props} checked={checked}>
        {face}
      </M.CheckboxItem>
    );
    const section = o.section && (
      <M.Label className="ui-muted ui-command-section">{text(o.section)}</M.Label>
    );
    return choices ? (
      <Fragment key={o.id}>
        {section}
        {item}
      </Fragment>
    ) : (
      <M.Group key={o.id}>
        {section}
        {item}
      </M.Group>
    );
  });
  const content = (
    <M.Content
      {...usePart("menu", "rest", undefined, "menu")}
      aria-label={text(p.label)}
      aria-labelledby={undefined}
      align="start"
      side={p.trigger?.placement === "above" ? "top" : "bottom"}
      sideOffset={4}
      collisionPadding={8}
      style={p.trigger && { maxHeight: "var(--radix-dropdown-menu-content-available-height)" }}
      onFocus={(e) => {
        // Choices open on the one that holds, not on the first.
        const held = e.currentTarget.querySelector<HTMLElement>('[aria-checked="true"]');
        if (choices && held && e.target === e.currentTarget) {
          e.preventDefault();
          held.focus();
        }
      }}
      onKeyDown={(e) => {
        // The key closes this menu only, not the panel or sheet the menu was opened from.
        if (p.trigger && e.key === "Escape") e.stopPropagation();
      }}
    >
      {choices ? <M.RadioGroup value={p.value}>{items}</M.RadioGroup> : items}
    </M.Content>
  );
  return (
    <M.Root
      open={p.trigger ? open : true}
      modal={false}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) p.onDismiss?.();
      }}
    >
      {p.trigger ? (
        <>
          <M.Trigger asChild>
            <button
              {...opener}
              type="button"
              className="ui-button ui-menu-trigger"
              data-part="trigger"
              data-variant="quiet"
              data-size="sm"
              data-open={open}
              aria-label={text(p.trigger.name ?? p.trigger.label)}
            >
              <span className="ui-menu-label">{text(p.trigger.label)}</span>
              <Glyph icon={BASE_ICONS["chevron-down"]} px={16} />
            </button>
          </M.Trigger>
          <M.Portal container={portal}>{content}</M.Portal>
        </>
      ) : (
        <div className="ui-menu-inline">{content}</div>
      )}
    </M.Root>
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
export function Peek<R extends U.UiRegistry>(p: U.PeekProps<R, ReactNode> & Icons): JSX.Element {
  const { text, form, anchors, portal, preview } = useUi(),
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
    const local = (e: Event) =>
      !preview ||
      (e.target instanceof Element &&
        e.target.closest(".ui-scoped") === portal?.closest(".ui-scoped"));
    const away = (e: PointerEvent) => {
      if (local(e) && e.target instanceof Node && !refs.floating.current?.contains(e.target))
        p.onDismiss();
    };
    const key = (e: KeyboardEvent) => {
      if (local(e) && e.key === "Escape") p.onDismiss();
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", key);
    };
  }, [refs, p, preview, portal]);
  return p.open && (!preview || portal) ? (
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
