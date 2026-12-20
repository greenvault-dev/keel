import {
  type BarProps,
  type PageProps,
  READING_KEY_ATTRIBUTE,
  type SectionProps,
  type VirtualListProps,
} from "@keel-kit/ui-contracts";
import { useVirtualizer } from "@tanstack/react-virtual";
import { type JSX, type ReactNode, useCallback, useLayoutEffect, useRef, useState } from "react";
import { useStickToBottom } from "use-stick-to-bottom";
import { usePart, useUi } from "./provider.tsx";
export function Page(p: PageProps<ReactNode>): JSX.Element {
  const { scroll, text } = useUi(),
    ref = useRef<HTMLElement>(null),
    part = usePart("page", "rest");
  const Landmark = p.landmark === "region" ? "section" : "main";
  const reading = useRef(p.initialPosition);
  const positionChanged = useRef(p.onPositionChange);
  positionChanged.current = p.onPositionChange;
  useLayoutEffect(() => {
    const el = ref.current,
      k = p.restoreKey;
    if (el && k) {
      el.scrollTop = scroll.get(k) ?? 0;
      return () => scroll.set(k, el.scrollTop);
    }
    return undefined;
  }, [p.restoreKey, scroll, Landmark]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || (!reading.current && !positionChanged.current)) return undefined;
    const sections = () =>
      Array.from(el.querySelectorAll<HTMLElement>("[" + READING_KEY_ATTRIBUTE + "]"));
    function read() {
      if (!el?.clientHeight) return;
      const top = el.getBoundingClientRect().top;
      const nodes = sections();
      const section =
        nodes.find((node) => node.getBoundingClientRect().bottom > top) ?? nodes.at(-1);
      const key = section?.getAttribute(READING_KEY_ATTRIBUTE);
      reading.current =
        section && key && el.scrollTop > 0
          ? { id: key, offset: top - section.getBoundingClientRect().top }
          : undefined;
      positionChanged.current?.(reading.current ?? null);
    }
    function restore() {
      const saved = reading.current;
      if (!el?.clientHeight || !saved) return;
      const section = sections().find(
        (node) => node.getAttribute(READING_KEY_ATTRIBUTE) === saved.id,
      );
      if (section)
        el.scrollTop +=
          section.getBoundingClientRect().top - el.getBoundingClientRect().top + saved.offset;
    }
    restore();
    const resize = new ResizeObserver(restore);
    resize.observe(el);
    el.addEventListener("scroll", read);
    return () => {
      resize.disconnect();
      el.removeEventListener("scroll", read);
    };
  }, [Landmark]);
  return (
    <Landmark {...part} ref={ref} aria-label={text(p.title)}>
      {p.children}
    </Landmark>
  );
}
function useScrollState(limit: number) {
  const ref = useRef<HTMLElement>(null);
  const [past, set] = useState(false);
  useLayoutEffect(() => {
    const read = (e: Event) => {
      const target = e.target;
      if (!(target instanceof HTMLElement && target.matches(".ui-page,.ui-virtual-list"))) return;
      const owner = ref.current?.closest(".ui-page,.ui-main,.ui-dock,.ui-sheet,.ui-drawer");
      if (owner && !owner.contains(target)) return;
      // Collapsing a bar also shortens the scroll distance of an end-anchored list.
      const offset = target.scrollTop;
      set((collapsed) => offset > (collapsed ? limit / 2 : limit));
    };
    document.addEventListener("scroll", read, true);
    return () => document.removeEventListener("scroll", read, true);
  }, [limit]);
  return {
    past,
    attach: (part: ReturnType<typeof usePart>) => ({
      ...part,
      ref: (node: HTMLElement | null) => {
        ref.current = node;
        part.ref(node);
      },
    }),
  };
}
export function Bar(p: BarProps<ReactNode>): JSX.Element {
  const { text } = useUi(),
    { past, attach } = useScrollState(48);
  return (
    <header
      {...attach(usePart("bar", past ? "minimized" : "rest", undefined, "bar"))}
      role={p.edge === "top" ? "banner" : "toolbar"}
      data-edge={p.edge}
    >
      {p.leading}
      <strong className="ui-grow">{text(p.title)}</strong>
      {p.children}
      {p.trailing}
    </header>
  );
}
export function Section(p: SectionProps<ReactNode>): JSX.Element {
  const { text } = useUi(),
    { past, attach } = useScrollState(0),
    label = text(p.label);
  return (
    <section
      {...attach(
        usePart("section", p.collapsed ? "collapsed" : past ? "sticky" : "rest", p.anchor),
      )}
      role="group"
      data-variant={p.variant}
      aria-label={label}
    >
      <header className="ui-section-head">
        {p.onToggle ? (
          <button
            className="ui-control"
            type="button"
            aria-expanded={!p.collapsed}
            onClick={() => p.onToggle?.(!p.collapsed)}
          >
            {label}
          </button>
        ) : (
          label
        )}{" "}
        {p.count}
        {p.action && (
          <button type="button" className="ui-control" onClick={() => p.action?.onPress()}>
            {text(p.action.label)}
          </button>
        )}
      </header>
      {!p.collapsed && p.children}
      {p.footer && <footer className="ui-muted">{text(p.footer)}</footer>}
    </section>
  );
}
export function VirtualList<T>(p: VirtualListProps<T, ReactNode>): JSX.Element {
  const { text } = useUi(),
    root = useRef<HTMLDivElement>(null),
    content = useRef<HTMLDivElement>(null);
  const end = p.anchor === "end",
    stick = useStickToBottom({ initial: false, resize: "instant" });
  const [phase, set] = useState("rest"),
    [held, hold] = useState<readonly T[] | null>(null);
  const items = held && held.length && p.items[0] !== held[0] ? held : p.items;
  const host = useCallback(
    () =>
      p.host === "ancestor"
        ? (root.current?.closest<HTMLElement>(".ui-page") ?? root.current)
        : root.current,
    [p.host],
  );
  const itemAt = useCallback(
    (i: number): T => {
      if (!(i in items)) throw new Error("Missing virtual item");
      return items[i]!;
    },
    [items],
  );
  const key = useCallback((i: number) => p.itemKey(itemAt(i)), [itemAt, p]);
  const v = useVirtualizer<HTMLElement, HTMLDivElement>({
    count: items.length,
    getScrollElement: host,
    getItemKey: key,
    estimateSize: () => p.estimateSize ?? 64,
    overscan: 5,
    anchorTo: p.anchor,
    followOnAppend: end && !stick.escapedFromLock,
    useFlushSync: false,
  });
  const pending = useRef(p.initialPosition);
  const pinned = useRef(end && !pending.current);
  useLayoutEffect(() => {
    const saved = pending.current;
    if (!saved) return;
    const index = items.findIndex((item) => p.itemKey(item) === saved.id);
    if (index < 0 || !host()?.clientHeight) return;
    const bounds = v.getOffsetForIndex(index, "start");
    if (!bounds) return;
    v.scrollToOffset(bounds[0] + saved.offset);
    pending.current = undefined;
  }, [items, host, key, v, v.scrollRect?.height]);
  const stayAtEnd = useCallback(() => {
    const el = host();
    if (el && pinned.current && end && el.clientHeight && el.scrollHeight > el.clientHeight)
      el.scrollTop = el.scrollHeight;
  }, [host, end]);
  // Align in the commit that changed the spacer, before the next paint.
  useLayoutEffect(stayAtEnd, [stayAtEnd, v.getTotalSize()]);
  const callbacks = useRef(p);
  callbacks.current = p;
  useLayoutEffect(() => {
    const el = host();
    if (!el) return undefined;
    const start = () => {
        pending.current = undefined;
        if (callbacks.current.holdPrependDuringGesture) hold(callbacks.current.items);
      },
      release = () => hold(null);
    let edge = "",
      previousTop = el.scrollTop;
    const resize = new ResizeObserver(stayAtEnd);
    // Streamed text and viewport variables can change the layout one frame before resize delivery.
    const mutation = new MutationObserver(stayAtEnd);
    if (end) {
      resize.observe(el);
      mutation.observe(el, { childList: true, subtree: true, characterData: true });
      mutation.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });
      if (content.current) resize.observe(content.current);
    }
    function read() {
      if (!el) return;
      const top = el.scrollTop <= 0,
        bottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 1;
      if (el.clientHeight > 0 && callbacks.current.onPositionChange && !pending.current) {
        const row = v.getVirtualItems().find((item) => item.end > el.scrollTop);
        if (row)
          callbacks.current.onPositionChange(
            (end ? bottom : top)
              ? null
              : {
                  id: String(row.key),
                  offset: el.scrollTop - row.start,
                },
          );
      }
      if (bottom) pinned.current = true;
      else if (el.scrollTop < previousTop || !end) pinned.current = false;
      previousTop = el.scrollTop;
      const next = top ? "start" : bottom ? "end" : "";
      if (edge !== next) {
        if (top) callbacks.current.onStartReached?.();
        else if (bottom) callbacks.current.onEndReached?.();
        edge = next;
      }
      set(
        top && callbacks.current.onStartReached
          ? "paging"
          : (end ? bottom : top)
            ? "pinned"
            : "rest",
      );
    }
    if (end) {
      stick.scrollRef(el);
      // The content observer in use-stick-to-bottom stops one pixel short.
      // Keep its escape tracking and let the virtualizer own exact offsets.
      stayAtEnd();
    }
    el.addEventListener("scroll", read);
    el.addEventListener("pointerdown", start);
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    return () => {
      mutation.disconnect();
      resize.disconnect();
      el.removeEventListener("scroll", read);
      el.removeEventListener("pointerdown", start);
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
      if (end) {
        stick.scrollRef(null);
      }
    };
  }, [end, host, stayAtEnd, stick.scrollRef, v]);
  return (
    <div
      {...usePart("virtual-list", phase)}
      ref={root}
      role={p.role ?? "list"}
      aria-label={text(p.label)}
      data-host={p.host}
      data-anchor={p.anchor}
    >
      <div className="ui-spacer" ref={content} style={{ height: v.getTotalSize() }}>
        {v.getVirtualItems().map((item) => (
          <div
            ref={v.measureElement}
            className="ui-item"
            key={item.key}
            data-index={item.index}
            data-item-key={String(item.key)}
            style={{ transform: "translateY(" + item.start + "px)" }}
          >
            {p.renderItem(itemAt(item.index), item.index)}
          </div>
        ))}
      </div>
    </div>
  );
}
