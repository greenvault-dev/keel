import { BASE_ICONS } from "@keel-kit/icons";
import {
  type BarProps,
  type PageProps,
  READING_KEY_ATTRIBUTE,
  type SectionProps,
  type VirtualListProps,
} from "@keel-kit/ui-contracts";
import { elementScroll, measureElement, useVirtualizer } from "@tanstack/react-virtual";
import {
  createContext,
  type JSX,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useStickToBottom } from "use-stick-to-bottom";
import { Glyph } from "./glyph.tsx";
import { PageFrame } from "./page-frame.tsx";
import { usePart, useUi } from "./provider.tsx";
import { TabStop } from "./tab-stop.ts";

const CONTROL = "button:not(:disabled),a[href],.ui-row-face";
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
      if (!section) return;
      late.disconnect();
      el.scrollTop +=
        section.getBoundingClientRect().top - el.getBoundingClientRect().top + saved.offset;
    }
    // Content that loads later, such as an editor, brings the saved place along.
    const late = new MutationObserver(restore);
    if (reading.current) late.observe(el, { childList: true, subtree: true });
    restore();
    const resize = new ResizeObserver(restore);
    // The outer size only. A notice changes the padding, and nothing moves then.
    resize.observe(el, { box: "border-box" });
    el.addEventListener("scroll", read);
    return () => {
      late.disconnect();
      resize.disconnect();
      el.removeEventListener("scroll", read);
    };
  }, [Landmark]);
  return (
    <PageFrame paper={p.paper}>
      <Landmark {...part} ref={ref} aria-label={text(p.title)}>
        {p.children}
      </Landmark>
    </PageFrame>
  );
}
/** Below this width, in px, what stands behind the title of a bar moves to a line under it. */
const NARROW = 560;
const Narrow = createContext(false);
/** Whether the bar around this is too narrow for one line. */
export const useNarrow = (): boolean => useContext(Narrow);
/** Whether the page has scrolled further than `limit`. For a pinned heading: whether content runs under it. */
function useScrollState(limit: number, pinned = false) {
  const ref = useRef<HTMLElement>(null);
  const [past, set] = useState(false);
  useLayoutEffect(() => {
    const read = (e: Event) => {
      const target = e.target,
        node = ref.current;
      if (pinned) {
        if (!node || !(target instanceof HTMLElement && target.contains(node))) return;
        // Of all headings on a page only the one in front of scrolled content is held at the top.
        const { top } = target.getBoundingClientRect(),
          at = node.getBoundingClientRect();
        return set(at.top < top && at.bottom > top);
      }
      if (!(target instanceof HTMLElement && target.matches(".ui-page,.ui-virtual-list"))) return;
      const owner = node?.closest(".ui-page,.ui-main,.ui-dock,.ui-sheet,.ui-drawer");
      if (owner && !owner.contains(target)) return;
      if (!owner) {
        // In an app's own arrangement a pane that has a bar of its own does not move this one.
        let pane = target.parentElement;
        while (pane && !pane.querySelector(".ui-bar")) pane = pane.parentElement;
        if (!pane?.contains(node)) return;
      }
      // Collapsing a bar also shortens the scroll distance of an end-anchored list.
      const offset = target.scrollTop;
      set((collapsed) => offset > (collapsed ? limit / 2 : limit));
    };
    document.addEventListener("scroll", read, true);
    return () => document.removeEventListener("scroll", read, true);
  }, [limit, pinned]);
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
  const { text, form } = useUi(),
    { past, attach } = useScrollState(48),
    [bar, mount] = useState<HTMLElement | null>(null),
    [narrow, setNarrow] = useState(false),
    part = attach(
      usePart("bar", past && form === "phone" ? "minimized" : "rest", undefined, "bar"),
    );
  useLayoutEffect(() => {
    if (!bar) return undefined;
    const read = () => setNarrow(bar.offsetWidth < NARROW);
    read();
    const resize = new ResizeObserver(read);
    resize.observe(bar);
    return () => resize.disconnect();
  }, [bar]);
  return (
    <header
      {...part}
      ref={(node) => {
        part.ref(node);
        mount(node);
      }}
      role={p.edge === "top" ? "banner" : "toolbar"}
      data-edge={p.edge}
      data-narrow={narrow}
    >
      {p.leading}
      <strong className="ui-grow">{text(p.title)}</strong>
      <Narrow value={narrow}>{p.children}</Narrow>
      {p.trailing}
    </header>
  );
}
export function Section(p: SectionProps<ReactNode>): JSX.Element {
  const { text } = useUi(),
    { past, attach } = useScrollState(0, true),
    label = text(p.label);
  const heading = (
    <>
      {label}
      {p.count !== undefined && <span>{p.count}</span>}
    </>
  );
  return (
    <section
      {...attach(
        usePart("section", p.collapsed ? "collapsed" : past ? "sticky" : "rest", p.anchor),
      )}
      role="group"
      data-variant={p.variant}
      aria-label={label}
    >
      {(label || p.count !== undefined || p.action || p.onToggle) && (
        <header className="ui-section-head">
          {p.onToggle ? (
            <button
              className="ui-control"
              data-part="toggle"
              type="button"
              aria-expanded={!p.collapsed}
              onClick={() => p.onToggle?.(!p.collapsed)}
            >
              {heading}
              <Glyph icon={BASE_ICONS["chevron-down"]} px={16} />
            </button>
          ) : (
            heading
          )}
          {p.action && (
            <button
              type="button"
              className="ui-control"
              data-part="action"
              onClick={() => p.action?.onPress()}
            >
              {text(p.action.label)}
            </button>
          )}
        </header>
      )}
      {!p.collapsed && p.children}
      {p.footer && <footer className="ui-muted">{text(p.footer)}</footer>}
    </section>
  );
}
/** The question that a list shows at its end, if it is higher than the list. Its end alone would show the answers and
 * not what is asked. Whoever is answering it is past that. */
function highQuestion(list: HTMLElement) {
  const item = [...list.querySelectorAll<HTMLElement>(".ui-item:has(.ui-decision)")].at(-1);
  if (!item || item.offsetHeight <= list.clientHeight || item.contains(document.activeElement))
    return undefined;
  const end = item.getBoundingClientRect().bottom - list.getBoundingClientRect().top;
  const seen = end + list.scrollTop > list.scrollHeight - list.clientHeight;
  return seen ? item.dataset["itemKey"] : undefined;
}
/** What was asked of a list and is done, so that a list that is drawn anew does not do it again. */
const answered = new WeakSet<object>();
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
  const previousTop = useRef(0),
    /** When the reader last did something in the list. Infinite while a finger or the mouse button is down. */
    lastInput = useRef(-Infinity),
    /** Where the reader is, for a list that is hidden and shown again. Nothing while it follows its edge. */
    place = useRef<{ id: string; offset: number }>(undefined),
    pending = useRef(p.initialPosition),
    // Until the saved row is there, and for good if it never comes, the list shows its end.
    pinned = useRef(end),
    /** The last question that was brought into view from its beginning. The reader goes on from there. */
    begun = useRef<string>(undefined);
  const v = useVirtualizer<HTMLElement, HTMLDivElement>({
    count: items.length,
    getScrollElement: host,
    getItemKey: key,
    estimateSize: () => p.estimateSize ?? 64,
    overscan: 5,
    anchorTo: p.anchor,
    followOnAppend: end && pinned.current && !stick.escapedFromLock,
    useFlushSync: false,
    // In a hidden list every row measures nothing. What was known of them holds until it shows again.
    measureElement(el, entry, instance) {
      const known = instance.measurementsCache[instance.indexFromElement(el)]?.size,
        box = instance.scrollElement;
      if (known !== undefined && !box?.clientHeight) return known;
      // The list hears of its own new height a frame late. Measured against the old one, it can take itself to be
      // at its end and move the reader along with a new row.
      if (box?.clientHeight && box.clientHeight !== instance.scrollRect?.height)
        instance.scrollRect = { width: box.clientWidth, height: box.clientHeight };
      return measureElement(el, entry, instance);
    },
    // A row that shrinks moves the list up before the spacer follows. Only a move nobody wrote is the reader's.
    scrollToFn(offset, options, instance) {
      elementScroll(offset, options, instance);
      previousTop.current = instance.scrollElement?.scrollTop ?? 0;
    },
  });
  const previousRequest = useRef(p.endRequest),
    previousEnd = useRef(end);
  const { showItem } = p,
    [, again] = useState(0);
  useLayoutEffect(() => {
    const el = host();
    if (!showItem || answered.has(showItem) || !el?.clientHeight) return undefined;
    if (!items.some((item) => p.itemKey(item) === showItem.key)) return undefined;
    const row = v.elementsCache.get(showItem.key),
      box = el.getBoundingClientRect(),
      at = row?.getBoundingClientRect();
    // One that is higher than the list is there when it starts at the top.
    const there =
      at && at.top > box.top - 2 && (at.bottom < box.bottom + 2 || at.top < box.top + 2);
    if (!row || !there) {
      pending.current = { id: showItem.key, offset: 0 };
      return undefined;
    }
    // The dialog that asked for it can still be closing. Until then nothing behind it takes the focus.
    const behind = row.closest("[inert]");
    if (behind) {
      const opened = new MutationObserver(() => again((n) => n + 1));
      opened.observe(behind, { attributeFilter: ["inert"] });
      return () => opened.disconnect();
    }
    answered.add(showItem);
    row.tabIndex = -1;
    row.addEventListener("blur", () => row.removeAttribute("tabindex"), { once: true });
    row.focus({ preventScroll: true });
    return undefined;
  });
  useLayoutEffect(() => {
    const saved = pending.current;
    if (!saved) return;
    const index = items.findIndex((item) => p.itemKey(item) === saved.id);
    const el = host();
    if (index < 0) return;
    pinned.current = false;
    // The spacer can fill the host before its viewport has been constrained.
    // Wait for a scroll range so the browser cannot clamp the saved offset to zero.
    if (!el?.clientHeight || el.scrollHeight <= el.clientHeight) return;
    const bounds = v.getOffsetForIndex(index, "start");
    if (!bounds) return;
    v.scrollToOffset(bounds[0] + saved.offset);
    previousTop.current = el.scrollTop;
    // A row that was only estimated moves its own start once it is drawn. The place holds when its size is known.
    const drawn = v.elementsCache.get(key(index));
    const size = v.measurementsCache[index]?.size;
    if (drawn && size !== undefined && Math.abs(drawn.offsetHeight - size) <= 1)
      pending.current = undefined;
    // A browser that kept the offset of a hidden list reports no scroll, and the rows would stay those of the top.
    if (v.scrollOffset !== el.scrollTop) el.dispatchEvent(new Event("scroll"));
  });
  /**
   * Whether a list that stands higher than before was scrolled there. A message field that is shorter for a moment
   * moves it a line or two as well, and nobody asked for that. Find in page scrolls without an input, but further.
   */
  const scrolledUp = useCallback((el: HTMLElement) => {
    if (el.scrollTop >= previousTop.current) return false;
    const left = el.scrollHeight - el.scrollTop - el.clientHeight;
    return left > el.clientHeight / 4 || performance.now() - lastInput.current < 1000;
  }, []);
  const stayAtEnd = useCallback(() => {
    const el = host();
    if (!el?.clientHeight || !v.options.count) {
      // A list that is hidden, or empty while its log is read again, loses its offset. It keeps the reader's place.
      previousTop.current = 0;
      pending.current ??= place.current;
      if (end && pending.current) pinned.current = true;
      return;
    }
    if (!pinned.current || !end || el.scrollHeight <= el.clientHeight) return;
    // A scroll of the reader, or of the browser to a focused control, can be seen here before its event arrives.
    // Going back to the end would undo it.
    // Content that got shorter also moves the list up, but then the list is at its end.
    if (scrolledUp(el) && el.scrollHeight - el.scrollTop - el.clientHeight > 1) {
      pinned.current = false;
      return;
    }
    const question = highQuestion(el);
    if (question !== undefined && question !== begun.current) {
      begun.current = question;
      pending.current = { id: question, offset: 0 };
      again((n) => n + 1);
      return;
    }
    el.scrollTop = el.scrollHeight;
    // A scroll back up can coalesce with this write into a single event.
    previousTop.current = el.scrollTop;
  }, [host, end, v, scrolledUp]);
  useLayoutEffect(() => {
    // The count at mount is the baseline. Only a new request supersedes a saved row.
    const requested = p.endRequest !== undefined && p.endRequest !== previousRequest.current;
    previousRequest.current = p.endRequest;
    if (end !== previousEnd.current) pinned.current = end && !pending.current;
    previousEnd.current = end;
    if (end && requested) {
      pending.current = undefined;
      pinned.current = true;
      previousTop.current = 0;
      stayAtEnd();
    }
  }, [end, p.endRequest, stayAtEnd]);
  // Align in the commit that changed the spacer, before the next paint.
  useLayoutEffect(stayAtEnd, [stayAtEnd, v.getTotalSize()]);
  const callbacks = useRef(p);
  callbacks.current = p;
  useLayoutEffect(() => {
    const el = host();
    if (!el) return undefined;
    // A saved position that turns up late must not move what the reader has begun to scroll.
    const input = () => {
        lastInput.current = Math.max(lastInput.current, performance.now());
      },
      begin = () => {
        input();
        pending.current = undefined;
      },
      start = () => {
        begin();
        lastInput.current = Infinity;
        if (callbacks.current.holdPrependDuringGesture) hold(callbacks.current.items);
      },
      release = () => {
        if (lastInput.current === Infinity) lastInput.current = performance.now();
        hold(null);
      };
    let edge = "";
    previousTop.current = el.scrollTop;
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
      // A list that is being hidden or emptied also reports a scroll, to nowhere.
      if (!el?.clientHeight || !v.options.count) return;
      const top = el.scrollTop <= 0,
        bottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 1;
      if (bottom && !pending.current) pinned.current = true;
      else if (!end || scrolledUp(el)) pinned.current = false;
      else if (pinned.current) stayAtEnd();
      previousTop.current = el.scrollTop;
      if (!pending.current) {
        const row = v.getVirtualItems().find((item) => item.end > el.scrollTop);
        if (row) {
          // A list that follows its end is about to go there. Where it stands until then is nobody's place.
          place.current = (end ? pinned.current : top)
            ? undefined
            : { id: String(row.key), offset: el.scrollTop - row.start };
          callbacks.current.onPositionChange?.(place.current ?? null);
        }
      }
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
    el.addEventListener("wheel", begin, { passive: true });
    el.addEventListener("keydown", begin);
    el.addEventListener("focusin", input);
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    return () => {
      mutation.disconnect();
      resize.disconnect();
      el.removeEventListener("scroll", read);
      el.removeEventListener("pointerdown", start);
      el.removeEventListener("wheel", begin);
      el.removeEventListener("keydown", begin);
      el.removeEventListener("focusin", input);
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
      if (end) {
        stick.scrollRef(null);
      }
    };
  }, [end, host, stayAtEnd, scrolledUp, stick.scrollRef, v]);
  const tabs = (index: number) => p.tabFrom === undefined || index >= p.tabFrom;
  const part = usePart("virtual-list", phase);
  const list = (
    <div
      {...part}
      ref={root}
      role={p.role ?? "list"}
      aria-label={text(p.label)}
      data-host={p.host}
      data-anchor={p.anchor}
      {...(p.tabFrom !== undefined && { onKeyDown: walk })}
    >
      <div className="ui-spacer" ref={content} style={{ height: v.getTotalSize() }}>
        {v.getVirtualItems().map((item) => (
          <div
            ref={v.measureElement}
            className="ui-item"
            key={item.key}
            data-index={item.index}
            data-item-key={String(item.key)}
            data-tabs={tabs(item.index)}
            style={{ transform: "translateY(" + item.start + "px)" }}
          >
            <TabStop value={tabs(item.index)}>
              {p.renderItem(itemAt(item.index), item.index)}
            </TabStop>
          </div>
        ))}
      </div>
    </div>
  );
  const { skip, jump } = p;
  if (!skip && !jump) return list;
  return (
    <>
      {skip && (
        <div className="ui-skip">
          <button type="button" className="ui-button" onClick={() => skip.onPress()}>
            {text(skip.label)}
          </button>
        </div>
      )}
      {list}
      {jump && (
        <div className="ui-jump">
          <button
            type="button"
            className="ui-button"
            aria-label={text(jump.label)}
            onClick={() => jump.onPress()}
          >
            <Glyph icon={BASE_ICONS["arrow-down"]} px={16} />
            {!jump.labelHidden && text(jump.label)}
          </button>
        </div>
      )}
    </>
  );
}
/** Leads the arrow keys from control to control: up and down between the items, left and right within one. */
function walk(e: KeyboardEvent<HTMLElement>) {
  const { target: at, currentTarget: list, key } = e;
  if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  const step = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 }[key];
  if (!step || !(at instanceof HTMLElement) || !at.matches(CONTROL)) return;
  const item = at.closest(".ui-item");
  if (!item || !list.contains(item)) return;
  const controls = (el: Element) =>
    [...el.querySelectorAll<HTMLElement>(CONTROL)].filter((node) => node.getClientRects().length);
  let next: HTMLElement | undefined;
  if (key === "ArrowLeft" || key === "ArrowRight") {
    const own = controls(item);
    next = own[own.indexOf(at) + step];
  } else {
    const more = at.matches(".ui-menu-more");
    const items = [...list.querySelectorAll(".ui-item")];
    for (let i = items.indexOf(item) + step; !next && items[i]; i += step) {
      const found = controls(items[i]!);
      // From the button of a message to that of the next one, past the links in it.
      next = (more && found.find((node) => node.matches(".ui-menu-more"))) || found[0];
    }
  }
  if (!next) return;
  e.preventDefault();
  next.focus();
}
