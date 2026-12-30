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
import * as P from "@radix-ui/react-popover";
import {
  type CSSProperties,
  type JSX,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  type SyntheticEvent,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { FOCUSABLE, focusFirst, focusLost, selectValue, tabStops } from "./focus.ts";
import { Sash } from "./gesture.tsx";
import { Glyph } from "./glyph.tsx";
import { settleNotices } from "./notices.ts";
import { PageSpace } from "./page-frame.tsx";
import { POPOVER_GAP, popoverSpan } from "./popover.ts";
import { fixedBottom, useFocusReturn, useLayer, usePart, useUi } from "./provider.tsx";

/** Draws a slot's own element only when the slot is filled. A host may pass `false` for an empty one. */
function filled(slot: ReactNode) {
  return slot != null && slot !== false;
}
function Close({ onPress }: { onPress(this: void): void }) {
  const { text } = useUi(),
    label = text(U.uiWord("close"));
  return (
    <button
      type="button"
      className="ui-control ui-layer-close"
      data-part="close"
      aria-label={label}
      title={label}
      onClick={onPress}
    >
      <Glyph icon={BASE_ICONS.close} px={20} />
    </button>
  );
}
/** The secondary pane's width and limits in the space the shell has right now. */
function usePaneWidth(p: U.ShellFrameProps<ReactNode>, panel: boolean) {
  const shell = useRef<HTMLDivElement>(null),
    nav = useRef<HTMLDivElement>(null),
    aside = useRef<HTMLDivElement>(null);
  const [space, measure] = useState(Infinity);
  const sides = filled(p.nav) + "/" + filled(p.aside);
  useLayoutEffect(() => {
    const frame = shell.current;
    if (!panel || !frame) return undefined;
    const beside = [nav.current, aside.current].filter((el) => el !== null);
    const read = () =>
      measure(beside.reduce((rest, el) => rest - el.offsetWidth, frame.clientWidth));
    read();
    const resize = new ResizeObserver(read);
    for (const el of [frame, ...beside]) resize.observe(el);
    return () => resize.disconnect();
  }, [panel, sides]);
  const [main, second] =
    p.panelContent === "page" ? (["dock", "page"] as const) : (["page", "dock"] as const);
  const { min: least, max: most } = U.PANE_WIDTHS[second];
  const wanted = p.divider?.min ?? Math.min(p.dockWidth, least),
    mainMin = p.mainMin ?? U.PANE_WIDTHS[main].min;
  // When both panes cannot have their minimum, they give way in proportion. The main one never gets the smaller part.
  const half = Math.floor(space / 2);
  const min = Math.min(wanted, half, Math.round((space * wanted) / (wanted + mainMin)));
  const max = Math.max(min, Math.min(p.divider?.max ?? most, half, space - mainMin));
  const limit = (width: number) => Math.max(min, Math.min(max, width));
  return { shell, nav, aside, min, max, limit, width: limit(p.dockWidth) };
}
/**
 * A pane that leaves takes the control that hid it along. Focus then goes to the pane that came or stayed, to the
 * end of its bar, where the way back stands.
 */
function usePaneFocus(shell: RefObject<HTMLElement | null>, mode: U.ShellFrameProps["dockMode"]) {
  const used = useRef<Element>(null),
    previous = useRef(mode);
  useLayoutEffect(() => {
    const before = previous.current,
      at = used.current;
    previous.current = mode;
    if (before === mode || mode === "sheet" || before === "sheet" || !focusLost()) return;
    if (!at || (at.isConnected && !at.closest("[hidden]"))) return;
    const dock = mode === "home" || (mode === "panel" && before === "hidden"),
      pane = shell.current?.querySelector(dock ? ":scope > .ui-dock" : ".ui-main"),
      controls = pane?.querySelector(".ui-bar")?.querySelectorAll<HTMLElement>(FOCUSABLE);
    if (controls?.length) controls[controls.length - 1]?.focus({ preventScroll: true });
    else focusFirst(pane);
  }, [shell, mode]);
  // WebKit focuses no button on a press, so a press counts as well.
  return (e: SyntheticEvent) => {
    if (e.target instanceof Element) used.current = e.target;
  };
}
/** The panes with something to focus, in the order of the document and from left to right. */
function panesOf(shell: HTMLElement) {
  const inPage = [...shell.querySelectorAll(".ui-shell-nav,.ui-main,.ui-shell-aside,.ui-dock")]
    .map((pane) => ({ stops: tabStops(pane), x: pane.getBoundingClientRect().x }))
    .filter(({ stops }) => stops.length > 0);
  return { inPage, seen: inPage.toSorted((a, b) => a.x - b.x) };
}
/**
 * Leads the Tab key through the panes as they stand on the screen. The panes keep their place in the document when they
 * change sides, because a pane that moves there loses its scroll position and whatever runs in it.
 */
function tabAsSeen(e: KeyboardEvent<HTMLElement>, left: RefObject<boolean>) {
  if (e.key !== "Tab" || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
  const { activeElement: at } = document,
    { inPage, seen } = panesOf(e.currentTarget),
    from = seen.findIndex(({ stops }) => stops.at(e.shiftKey ? 0 : -1) === at),
    here = seen[from];
  if (!here) return;
  const next = seen[from + (e.shiftKey ? -1 : 1)];
  if (next) {
    e.preventDefault();
    next.stops.at(e.shiftKey ? -1 : 0)?.focus();
    // The browser goes on from the end of the document, so it leaves the shell and not only the pane.
  } else {
    inPage
      .at(e.shiftKey ? 0 : -1)
      ?.stops.at(e.shiftKey ? 0 : -1)
      ?.focus({ preventScroll: true });
    left.current = true;
  }
}
/** The Tab key comes back at an end of the document. It then goes to the end that is seen there. */
function backAsSeen(shell: HTMLElement, at: Element) {
  const { inPage, seen } = panesOf(shell);
  for (const end of [0, -1]) {
    const to = seen.at(end)?.stops.at(end);
    if (at === inPage.at(end)?.stops.at(end) && to !== at) {
      to?.focus();
      return;
    }
  }
}
export function ShellFrame(p: U.ShellFrameProps<ReactNode>): JSX.Element {
  const { text, viewport } = useUi(),
    ref = useRef<HTMLElement>(null),
    modal = p.dockMode === "sheet",
    panel = p.dockMode === "panel",
    secondaryPage = panel && p.panelContent === "page",
    home = p.dockMode === "home",
    withNav = home && p.form === "desktop" && p.panelContent === "page";
  const pane = usePaneWidth(p, panel),
    { divider } = p,
    onLeft = p.panelSide === "left",
    from = useRef(pane.width);
  // The dock stays mounted in every mode, so it cannot be a Sheet. It follows the same rules while it is modal.
  useLayer(modal ? { kind: "dock", dismiss: () => p.onDismiss() } : null);
  useFocusReturn(modal, null);
  const use = usePaneFocus(pane.shell, p.dockMode);
  /** The Tab key went out of the shell. */
  const left = useRef(false);
  useLayoutEffect(() => {
    if (modal) ref.current?.focus();
  }, [modal]);
  const dockLeft = U.dockOnLeft(p);
  const sash = panel && divider && (
    <Sash
      label={divider.label}
      value={{ now: pane.width, min: pane.min, max: pane.max }}
      reversed={!onLeft}
      atMinimum={pane.width <= pane.min}
      atMaximum={pane.width >= pane.max}
      onDragStart={() => {
        from.current = pane.width;
      }}
      onDrag={(delta) => {
        const width = pane.limit(from.current + (onLeft ? delta : -delta));
        // A divider that cannot move changes nothing, so the width kept for a wider window stays.
        if (width !== pane.width) divider.onResize(width);
      }}
      onDragEnd={() => {}}
      onReset={() => divider.onReset?.()}
    />
  );
  return (
    <div
      ref={pane.shell}
      className="ui-shell"
      onFocusCapture={(e) => {
        use(e);
        if (!left.current) return;
        left.current = false;
        if (panel) backAsSeen(e.currentTarget, e.target);
      }}
      onPointerDownCapture={(e) => {
        use(e);
        left.current = false;
      }}
      onKeyDown={panel ? (e) => tabAsSeen(e, left) : undefined}
      data-form={p.form}
      data-dock={p.dockMode}
      data-dock-side={panel && dockLeft ? "left" : "right"}
      data-secondary={panel ? (p.panelContent ?? "dock") : undefined}
      data-home-nav={withNav}
      style={{ paddingBottom: Math.max(0, p.keyboardInset - viewport.keyboard) }}
    >
      <div className="ui-workspace" hidden={home && !withNav} inert={modal}>
        {filled(p.nav) && (
          <div ref={pane.nav} className="ui-shell-nav">
            {p.nav}
          </div>
        )}
        <div
          className="ui-main"
          hidden={withNav}
          style={{ width: secondaryPage ? pane.width : undefined }}
        >
          {!home && !secondaryPage && p.header}
          {p.children}
        </div>
        {filled(p.aside) && (
          <div ref={pane.aside} className="ui-shell-aside" hidden={withNav}>
            {p.aside}
          </div>
        )}
      </div>
      {modal && <div className="ui-scrim" onClick={() => p.onDismiss()} />}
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
          width: panel && !secondaryPage ? pane.width : undefined,
          bottom: modal
            ? p.keyboardInset
              ? fixedBottom(viewport, p.keyboardInset)
              : "var(--ui-viewport-bottom)"
            : undefined,
        }}
        onKeyDown={(e) => {
          if (modal && escapes(e)) p.onDismiss();
        }}
      >
        {!dockLeft && sash}
        {(home || secondaryPage) && p.header}
        {modal && (
          <header className="ui-bar">
            <strong className="ui-grow">{text(p.dockTitle)}</strong>
            <Close onPress={() => p.onDismiss()} />
          </header>
        )}
        {p.dock}
        {dockLeft && sash}
      </section>
    </div>
  );
}
/** Escape pressed in the layer itself. React also passes on keys from layers opened inside this one. */
function escapes(e: KeyboardEvent) {
  return e.key === "Escape" && e.target instanceof Node && e.currentTarget.contains(e.target);
}
/** The small entrance of a surface that appears in place. */
function useEntry(content: HTMLElement | null) {
  const { prefs, paced } = useUi(),
    [response, damping] = paced(calibration.SPRINGS.lensOut);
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
}

interface Modal {
  id: string;
  open: boolean;
  kind: "sheet" | "drawer";
  sheetKind: U.Variant<"sheet">;
  rank?: number | undefined;
  source?: U.AnchorRef | undefined;
  dismissible: boolean;
  initialFocus: U.SheetInitialFocus;
  /** It lies beside the page, which stays in use. */
  beside: boolean;
  content: HTMLElement | null;
  dismiss(this: void): void;
}
/** What a sheet and a drawer share: a place in the stack, Escape, Back, and focus going in and out. */
function useModal(m: Modal): { active: boolean; first: boolean; zIndex: number } {
  const { layer, layers, dismiss } = useUi(),
    { id, open, beside, content, initialFocus, sheetKind, rank, source, dismissible } = m;
  const stacked = open && !beside,
    place = layers.layers.findIndex((l) => l.id === id),
    active = beside ? layers.layers.length === 0 : U.topSheet(layers)?.id === id;
  useLayer(
    open
      ? {
          kind: m.kind,
          sheetKind,
          dismissible,
          dismiss: m.dismiss,
          ...(rank !== undefined && { rank }),
        }
      : null,
  );
  useFocusReturn(open, content, source);
  useLayoutEffect(() => {
    if (stacked)
      layer({
        type: "open",
        id,
        kind: sheetKind,
        ...(rank !== undefined ? { rank } : {}),
        ...(source ? { source } : {}),
        dismissible,
      });
  }, [id, stacked, sheetKind, rank, dismissible, source, layer]);
  useLayoutEffect(
    () => (stacked ? () => layer({ type: "close", id }) : undefined),
    [stacked, layer, id],
  );
  useLayoutEffect(() => {
    dismiss.set(id, m.dismiss);
    return () => {
      dismiss.delete(id);
    };
  });
  const entered = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!content || !active || initialFocus === "none") return;
    // A sheet that comes back to the top gets focus back from the one that closed.
    if (entered.current === content) return;
    entered.current = content;
    const parts = initialFocus === "first" ? ["body", "actions"] : [];
    if (parts.some((part) => focusFirst(content.querySelector('[data-part="' + part + '"]'))))
      selectValue();
    else content.focus({ preventScroll: true });
  }, [content, active, initialFocus]);
  return { active, first: U.sheetScrimOwner(layers)?.id === id, zIndex: beside ? 99 : 101 + place };
}
/** What the geometry of a rising sheet writes on its element. */
const RISING = [
  "height",
  "inset-inline",
  "bottom",
  "transform",
  "border-end-start-radius",
  "border-end-end-radius",
];
export function Sheet(p: U.SheetProps<ReactNode>): JSX.Element {
  const { layer, text, scheduler, viewport, portal, paced, preview, prefs, form } = useUi(),
    id = useId(),
    title = text(p.title),
    [phase, set] = useState("rest");
  const scrim = useRef<HTMLDivElement>(null),
    ref = useRef<HTMLDivElement>(null),
    from = useRef<number | null>(null),
    tracker = useRef(createVelocityTracker());
  const page = useContext(PageSpace),
    rises = form === "phone",
    beside = !rises && p.placement === "side",
    // On a page it stands inside the page's own space, and only elsewhere at the edge of the window.
    pane = beside ? page : null,
    placement = rises ? "bottom" : pane ? "page" : (p.placement ?? "center"),
    // Where the page makes room for it, it is a part of that page.
    column = !!pane?.wide,
    dismissible = p.dismissible !== false,
    [content, mount] = useState<HTMLDivElement | null>(null);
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
    if (!rises) {
      geometry.current = () => {};
      return;
    }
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
    if (!p.open || !ref.current || ref.current.hidden || !rises) {
      if (previous && ref.current) {
        // The window grew while it was open. The stylesheet places it from here on.
        spring.stop();
        set("rest");
        for (const name of RISING) ref.current.style.removeProperty(name);
        scrim.current?.style.removeProperty("opacity");
      }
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
  useLayoutEffect(
    () =>
      p.open
        ? () => {
            spring.stop();
            set("rest");
          }
        : undefined,
    [p.open, spring],
  );
  const { active, first, zIndex } = useModal({
    id,
    open: p.open,
    kind: "sheet",
    sheetKind: p.kind,
    rank: p.rank,
    source: p.source,
    dismissible,
    initialFocus: p.initialFocus,
    beside,
    content,
    dismiss() {
      set("dismissing");
      p.onDismiss?.();
    },
  });
  // The page makes room for a column. Nothing else moves with it.
  useEntry(rises || pane?.wide ? null : content);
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
      dismissible,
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
  const container = pane ? pane.side : portal;
  if (!p.open || ((preview || pane) && !container)) return <div {...part} hidden />;
  const titleId = id + "-title";
  const surface = {
    ...part,
    ref: (el: HTMLDivElement | null) => {
      ref.current = el;
      mount(el);
      part.ref(el);
    },
    id,
    role: column ? "region" : p.kind === "confirm" ? "alertdialog" : "dialog",
    inert: !active,
    "data-covered": !active,
    tabIndex: -1,
    "data-kind": p.kind,
    "data-placement": placement,
    "data-readable": p.readable,
    onKeyDown: (e: KeyboardEvent) => {
      if (beside && dismissible && escapes(e)) p.onDismiss?.();
    },
  };
  const inside = (
    <>
      <header
        className="ui-layer-head"
        data-part="handle"
        onPointerDown={(e) => {
          if (!active || !rises || (e.target instanceof Element && e.target.closest("button")))
            return;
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
          if (from.current === null) return;
          from.current = null;
          settle(restingTop(), 0);
        }}
      >
        {pane ? (
          <h2 id={titleId} className="ui-title ui-grow">
            {title}
          </h2>
        ) : (
          <D.Title className="ui-title ui-grow">{title}</D.Title>
        )}
        {dismissible && p.onDismiss && <Close onPress={() => p.onDismiss?.()} />}
      </header>
      <div className="ui-layer-body" data-part="body">
        <PageSpace value={pane}>{p.children}</PageSpace>
      </div>
      {filled(p.actions) && (
        <footer className="ui-layer-actions" data-part="actions">
          {p.actions}
        </footer>
      )}
    </>
  );
  // On a page it needs nothing that the dialog brings, which would keep the Tab key also in a column.
  if (pane && container)
    return createPortal(
      <div {...surface} data-column={column || undefined} aria-labelledby={titleId}>
        {inside}
      </div>,
      container,
    );
  return (
    <D.Root open modal={false}>
      <D.Portal container={container}>
        {first && p.kind !== "standalone" && (
          <div
            ref={scrim}
            className="ui-scrim"
            data-part="scrim"
            onClick={() => layer({ type: "scrim" })}
          />
        )}
        <D.Content
          {...surface}
          aria-describedby={undefined}
          aria-modal={active && !preview && !beside}
          data-size={rises ? size : undefined}
          style={{ zIndex }}
          onOpenAutoFocus={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => e.preventDefault()}
          onEscapeKeyDown={(e) => e.preventDefault()}
          onInteractOutside={(e) => e.preventDefault()}
        >
          {inside}
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}
/** What is left between the place of a popover and the edges of its page and of the window. */
const ROOM: CSSProperties & Record<`--${string}`, string> = {
  "--ui-popover-room": "var(--radix-popper-available-height)",
  "--ui-popover-width": "var(--radix-popper-available-width)",
};
/** The height that shows all of a card, with what its body has scrolled away. */
function fullHeight(card: HTMLElement) {
  return [card, ...card.querySelectorAll('[data-part="body"]')].reduce(
    (sum, el) => sum + el.scrollHeight - el.clientHeight,
    card.offsetHeight,
  );
}
/** The element of the popover at an anchor, for the button that opens it. */
export const popoverId = (anchor: U.AnchorRef): string => "ui-popover-" + anchor.id;
export function Popover(p: U.PopoverProps<ReactNode>): JSX.Element {
  const { anchors, text, portal, preview } = useUi(),
    part = usePart("popover", p.open ? "open" : "closed", undefined, "popover");
  const [content, mount] = useState<HTMLDivElement | null>(null);
  const card = useRef<HTMLDivElement>(null);
  useEntry(content);
  useLayoutEffect(() => {
    settleNotices();
    return () => queueMicrotask(settleNotices);
  }, [content]);
  useLayer(p.open ? { kind: "popover", dismiss: () => p.onDismiss() } : null);
  useFocusReturn(p.open, content, p.anchor);
  useLayoutEffect(() => {
    if (!preview || !content || !portal) return;
    const anchor = anchors.get(p.anchor.id);
    const bounds = portal.getBoundingClientRect();
    const rect = anchor?.getBoundingClientRect();
    if (rect && (rect.top < bounds.top || rect.bottom > bounds.bottom))
      anchor?.scrollIntoView({ block: "nearest" });
  }, [content, portal, preview, anchors, p.anchor.id]);
  const quiet = p.initialFocus === "none";
  useEffect(() => {
    if (!quiet || !content) return undefined;
    // The card stands at the end of the document, where Tab would not find it.
    const enter = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Tab" || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || e.isComposing)
        return;
      if (e.defaultPrevented || content.contains(document.activeElement) || !focusFirst(content))
        return;
      e.preventDefault();
      e.stopPropagation();
    };
    // A text comes first and may need the key itself, for the next cell of a table. The panes come after.
    const ask = ({ target }: globalThis.KeyboardEvent) => {
      if (target instanceof HTMLElement) target.addEventListener("keydown", enter, { once: true });
    };
    document.addEventListener("keydown", ask, true);
    return () => document.removeEventListener("keydown", ask, true);
  }, [content, quiet]);
  const { placement } = p;
  const virtualRef = useMemo(
    () => ({
      current: {
        getBoundingClientRect() {
          const anchor = anchors.get(p.anchor.id),
            at = anchor?.getBoundingClientRect() ?? new DOMRect();
          if (preview || !anchor || !card.current) return at;
          const { visualViewport } = window,
            page = anchor.closest(".ui-page")?.getBoundingClientRect(),
            start = visualViewport?.offsetTop ?? 0,
            end = start + (visualViewport?.height ?? innerHeight);
          const space = {
            top: Math.max(start, page?.top ?? start),
            bottom: Math.min(end, page?.bottom ?? end),
          };
          // A card beside its place moves along the edge by itself.
          const height = placement === "beside" ? 0 : fullHeight(card.current);
          const { top, bottom } = popoverSpan(at, space, height, placement === "above");
          return new DOMRect(at.x, top, at.width, bottom - top);
        },
        // Names what scrolls the anchor, so that the card goes with it.
        get contextElement() {
          return anchors.get(p.anchor.id);
        },
      },
    }),
    [anchors, p.anchor, preview, placement],
  );
  // The card stays inside the page its anchor is on, so it does not cover the pane beside it.
  const page = p.open ? anchors.get(p.anchor.id)?.closest(".ui-page") : undefined;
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
            card.current = node;
            mount(node);
            part.ref(node);
          }}
          id={popoverId(p.anchor)}
          aria-label={text(p.label)}
          style={ROOM}
          collisionBoundary={preview && portal ? portal : (page ?? [])}
          {...(page && { collisionPadding: POPOVER_GAP })}
          updatePositionStrategy={preview ? "always" : "optimized"}
          onEscapeKeyDown={(e) => {
            if (portal && !portal.contains(e.target instanceof Node ? e.target : null))
              e.preventDefault();
          }}
          onInteractOutside={(e) => {
            const { target: at } = e;
            if (!(at instanceof Element)) return;
            // A toast speaks about what was done here. Its Undo leaves the card open.
            const elsewhere = preview && at.closest(".ui-scoped") !== portal?.closest(".ui-scoped");
            // A button that says whether this is open closes it by itself, and would open what is closed already.
            const opener = anchors.get(p.anchor.id);
            const own = opener?.hasAttribute("aria-expanded") && opener.contains(at);
            if (elsewhere || own || at.closest(".ui-notice")) e.preventDefault();
          }}
          onOpenAutoFocus={(e) => {
            if (quiet) e.preventDefault();
          }}
          onCloseAutoFocus={(e) => e.preventDefault()}
          align={p.align ?? "center"}
          sideOffset={POPOVER_GAP}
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
  const { text, portal, preview, layer } = useUi(),
    id = useId(),
    [content, mount] = useState<HTMLDivElement | null>(null),
    [delta, set] = useState(0),
    start = useRef<number | null>(null),
    part = usePart("drawer", !p.open ? "closed" : delta ? "dragging" : "open", undefined, "drawer");
  const { active, first, zIndex } = useModal({
    id,
    open: p.open,
    kind: "drawer",
    sheetKind: "modal",
    dismissible: true,
    initialFocus: "first",
    beside: false,
    content,
    dismiss: () => p.onDismiss(),
  });
  return p.open ? (
    <D.Root open modal={false}>
      <D.Portal container={portal}>
        {first && (
          <div className="ui-scrim" data-part="scrim" onClick={() => layer({ type: "scrim" })} />
        )}
        <D.Content
          {...part}
          ref={(el) => {
            mount(el);
            part.ref(el);
          }}
          id={id}
          aria-describedby={undefined}
          aria-modal={active && !preview}
          inert={!active}
          tabIndex={-1}
          data-edge={p.edge ?? "start"}
          style={{ zIndex, transform: "translateX(" + delta + "px)" }}
          onOpenAutoFocus={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => e.preventDefault()}
          onEscapeKeyDown={(e) => e.preventDefault()}
          onInteractOutside={(e) => e.preventDefault()}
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
          <header className="ui-layer-head">
            <D.Title className="ui-title ui-grow">{text(p.label)}</D.Title>
            {p.trailing}
            <Close onPress={() => p.onDismiss()} />
          </header>
          <div className="ui-layer-body" data-part="body">
            {p.children}
          </div>
        </D.Content>
      </D.Portal>
    </D.Root>
  ) : (
    <div {...part} hidden />
  );
}
