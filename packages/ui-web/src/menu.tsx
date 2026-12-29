import { autoUpdate, flip, offset, shift, useFloating } from "@floating-ui/react-dom";
import type { Label } from "@keel-kit/copy";
import { BASE_ICONS } from "@keel-kit/icons";
import * as U from "@keel-kit/ui-contracts";
import * as M from "@radix-ui/react-dropdown-menu";
import {
  Fragment,
  type JSX,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal, flushSync } from "react-dom";
import { caretPoint } from "./caret.ts";
import { byKeyboard, FOCUSABLE, openedFrom, placeOf } from "./focus.ts";
import { Glyph } from "./glyph.tsx";
import { Sheet } from "./layers.tsx";
import { useAnchor, useFocusReturn, useLayer, usePart, useUi } from "./provider.tsx";
import { shortcutText } from "./shortcut.ts";
import { useTabStop } from "./tab-stop.ts";

function follow(href: string, download: boolean) {
  const link = document.createElement("a");
  Object.assign(link, { href, target: "_blank", rel: "noopener noreferrer" });
  if (download) link.download = "";
  link.click();
}
function useEffects(): U.MenuEffects {
  const { notices } = useUi();
  function say(word: U.UiWord) {
    notices.show({ message: U.uiWord(word) });
  }
  const denied = () => say("denied");
  return {
    copy(text, cut, said) {
      // Only selected text can be copied by the keys that the other message names.
      const failed = said ? () => say("notCopied") : denied;
      if (!navigator.clipboard?.writeText) return failed();
      void navigator.clipboard.writeText(text).then(() => {
        cut?.();
        if (said) say("copied");
      }, failed);
    },
    paste(insert) {
      if (!navigator.clipboard?.readText) return denied();
      void navigator.clipboard.readText().then(insert, denied);
    },
    changed: () => say("changed"),
    open: (url) => follow(url, false),
    save: (url) => follow(url, true),
  };
}

type MenuTarget = U.MenuProps<U.UiRegistry, ReactNode>;

/** On a phone a menu is a sheet like any other. A mouse in a narrow window still points at a place. */
function useSheeted() {
  const { form, prefs } = useUi();
  return form === "phone" && prefs.pointer === "coarse";
}

const NOTHING: U.MenuHit = { text: "" };
function bind(
  p: Pick<MenuTarget, "items" | "onSelect">,
  effects: U.MenuEffects,
  hit = NOTHING,
): U.MenuCommand[] {
  return p.items.map((item) => ({
    ...item,
    run() {
      if (item.disabled) return;
      if (item.copy !== undefined) effects.copy(item.copy, undefined, true);
      else if (item.run) item.run(hit);
      else p.onSelect?.(item.id);
    },
  }));
}
/** The app's last word on the commands of a menu that has a name. */
function decide(
  policy: U.MenuPolicy | undefined,
  surface: string | undefined,
  commands: readonly U.MenuCommand[],
): { native: boolean; items: readonly U.MenuCommand[] } {
  const items = surface === undefined ? commands : (policy?.(surface, commands) ?? commands);
  return items === "native" ? { native: true, items: commands } : { native: false, items };
}

/** Text selected in what a menu belongs to. It can be read, not changed. */
function readSelection(body: Element, back: HTMLElement): U.TextMenuTarget | null {
  const selection = document.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0),
    kept = range.cloneRange();
  if (!range.intersectsNode(body)) return null;
  let selected = selection.toString();
  if (!body.contains(range.commonAncestorContainer)) {
    const part = range.cloneRange();
    if (!body.contains(part.startContainer)) part.setStart(body, 0);
    if (!body.contains(part.endContainer)) part.setEnd(body, body.childNodes.length);
    // Only a selection reads its words with their line breaks and without what nobody sees.
    const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
    selection.removeAllRanges();
    selection.addRange(part);
    selected = selection.toString();
    if (anchorNode && focusNode)
      selection.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
  }
  if (!selected.trim()) return null;
  return {
    selected,
    readOnly: true,
    // The words were taken when the menu opened.
    valid: () => true,
    replace() {},
    focus() {
      back.focus({ preventScroll: true });
      // Using the menu dropped the highlight. The words may be wanted again.
      if (!selection.isCollapsed) return;
      selection.removeAllRanges();
      selection.addRange(kept);
    },
  };
}
/** The link or image under the pointer or with the focus. */
function hitOn(el: Element, body: Element): Partial<U.MenuHit> {
  const link = el.closest("a[href]"),
    image = el.closest("img");
  return {
    ...(link instanceof HTMLAnchorElement &&
      body.contains(link) &&
      /^(https?|mailto|tel):/i.test(link.protocol) && { link: link.href }),
    ...(image?.currentSrc && body.contains(image) && { image: image.currentSrc }),
  };
}

interface Invocation {
  /** What gets focus back. */
  from: HTMLElement;
  point: U.MenuPoint | null;
  hit: U.MenuHit;
  text: U.TextMenuTarget | null;
  keyboard: boolean;
  /** Opened by the More button. */
  more: boolean;
}
interface Offer {
  opened: Invocation | undefined;
  /** Whether there is anything to offer before the menu opens. */
  any: boolean;
  /** Opens the menu from a button, or closes it. */
  toggle(this: void, from: HTMLElement, keyboard: boolean): void;
  attach(this: void, el: HTMLElement | null): void;
  /** For the element the commands belong to. */
  handlers: {
    onCompositionStart(this: void): void;
    onCompositionEnd(this: void): void;
    onContextMenu(this: void, e: MouseEvent<HTMLElement>): void;
    onKeyDown(this: void, e: KeyboardEvent<HTMLElement>): void;
  };
  menu: ReactNode;
}
/** One set of commands around an element, for the right mouse button, the keyboard and a More button. */
export function useMenuTarget(p: MenuTarget): Offer {
  const { menuPolicy, notices, prefs } = useUi();
  const effects = useEffects(),
    sheeted = useSheeted();
  const [attach, anchor] = useAnchor();
  const [opened, open] = useState<Invocation>();
  /** The next right click belongs to the browser. */
  const armed = useRef(false);
  const composing = useRef(false);

  function commands(target: U.TextMenuTarget | null, hit = NOTHING) {
    const own = bind(p, effects, hit);
    const ready = [
      ...(hit.link ? U.linkMenuCommands(hit.link, effects) : []),
      ...(hit.image ? U.imageMenuCommands(hit.image, effects) : []),
      ...U.textMenuCommands(target, effects),
    ];
    if (ready.length && prefs.pointer === "fine")
      ready.push({
        id: "browserMenu",
        label: U.uiWord("browserMenu"),
        section: "browser",
        shortcut: "Shift+RightClick",
        run() {
          armed.current = true;
          notices.show({ message: U.uiWord("armed") });
        },
      });
    // An owner replaces a ready command by using its id.
    const added = ready.filter(({ id }) => !own.some((item) => item.id === id));
    return decide(menuPolicy, p.surface, U.orderMenu([...own, ...added]));
  }
  function show(
    from: HTMLElement,
    body: Element,
    how: { at?: U.MenuPoint; on?: Element; keyboard: boolean; more?: boolean },
  ) {
    if (composing.current) return false;
    const { at = null, on, keyboard, more = false } = how;
    const capture = () => (p.textTarget ? p.textTarget() : readSelection(body, from));
    let target = capture();
    const hit = { ...(on && hitOn(on, body)), text: target?.selected ?? "" };
    const set = commands(target, hit);
    if ((!more && set.native) || !set.items.length) return false;
    armed.current = false;
    if (p.onTarget) {
      p.onTarget(at);
      target = capture();
    }
    const point = at ?? (keyboard && !more ? caretPoint(from) : null);
    open({
      from,
      point,
      hit: { ...hit, text: target?.selected ?? "" },
      text: target,
      keyboard,
      more,
    });
    return true;
  }
  /** The press that closed the menu decides where the focus goes next. */
  function away() {
    open(undefined);
    p.onDismiss?.();
  }
  function dismiss() {
    // What lies under a sheet takes no focus before the sheet is gone.
    if (sheeted) flushSync(() => open(undefined));
    else open(undefined);
    if (opened) {
      if (opened.text?.valid()) opened.text.focus();
      else if (opened.from.isConnected) opened.from.focus({ preventScroll: true });
    }
    p.onDismiss?.();
  }
  const { items } = commands(opened?.text ?? null, opened?.hit);
  return {
    opened,
    any: items.length > 0,
    attach,
    toggle(from, keyboard) {
      if (opened) dismiss();
      else show(from, from.parentElement ?? from, { keyboard, more: true });
    },
    handlers: {
      onCompositionStart() {
        composing.current = true;
      },
      onCompositionEnd() {
        composing.current = false;
      },
      onContextMenu(e) {
        const { currentTarget: body, target: on } = e;
        // React also passes on events from the open menu, which lies elsewhere in the page.
        if (e.defaultPrevented || !(on instanceof Element) || !body.contains(on)) return;
        e.stopPropagation();
        if (e.shiftKey || armed.current) {
          armed.current = false;
          return;
        }
        const near = on.closest<HTMLElement>(FOCUSABLE);
        const from =
          near && body.contains(near)
            ? near
            : (body.querySelector<HTMLElement>(":scope > .ui-menu-more") ?? body);
        if (show(from, body, { at: { x: e.clientX, y: e.clientY }, on, keyboard: false }))
          e.preventDefault();
      },
      onKeyDown(e) {
        const { currentTarget: body, target: from } = e;
        if (e.key === "Escape") armed.current = false;
        if (e.defaultPrevented || !U.menuShortcut(e)) return;
        if (!(from instanceof HTMLElement) || !body.contains(from)) return;
        e.stopPropagation();
        if (show(from, body, { on: from, keyboard: true })) e.preventDefault();
      },
    },
    menu: opened && items.length > 0 && (
      <Peek
        managed
        keyboard={opened.keyboard}
        variant="menu"
        open
        anchor={anchor}
        {...(opened.point && { point: opened.point })}
        label={p.label}
        items={items}
        onDismiss={dismiss}
        onAway={away}
        onSelect={(id) => {
          const item = items.find((candidate) => candidate.id === id);
          const stale = opened.text && !opened.text.valid();
          dismiss();
          if (stale) effects.changed();
          else if (item && !item.disabled) item.run();
        }}
      />
    ),
  };
}

export function Menu(p: MenuTarget): JSX.Element {
  return p.children === undefined ? <MenuList {...p} /> : <Target {...p} />;
}

function Target(p: MenuTarget) {
  const { text, icon, prefs } = useUi();
  const { opened, any, attach, toggle, handlers, menu } = useMenuTarget(p);
  const body = useRef<HTMLSpanElement>(null);
  const tabIndex = useTabStop();
  const wanted = p.more === "on-demand",
    onDemand = wanted && prefs.pointer === "fine",
    /** A finger has no hover. In a conversation a tap on a message shows its button. */
    byTap = wanted && !onDemand && p.layout === "block";
  const [tapped, tap] = useState(false);
  const target = useRef<HTMLSpanElement>(null);
  const [over, setOver] = useState(false),
    [within, setWithin] = useState(false);
  const latest = useRef(p);
  latest.current = p;
  const pointed = over || within || !!opened,
    points = p.onPoint !== undefined;
  useEffect(() => {
    const el = target.current;
    if (!el || !points) return undefined;
    // React misses the pointer leaving when the element under it has just been removed.
    const enter = (e: PointerEvent) => setOver(e.pointerType !== "touch"),
      leave = () => setOver(false);
    el.addEventListener("pointerenter", enter);
    el.addEventListener("pointerleave", leave);
    return () => {
      el.removeEventListener("pointerenter", enter);
      el.removeEventListener("pointerleave", leave);
    };
  }, [points]);
  useLayoutEffect(() => {
    // A focused button that is removed says nothing either.
    if (within && !target.current?.contains(document.activeElement)) setWithin(false);
  });
  useEffect(() => {
    if (!pointed) return undefined;
    latest.current.onPoint?.(true);
    return () => latest.current.onPoint?.(false);
  }, [pointed]);
  useEffect(() => {
    if (!tapped) return undefined;
    const away = (e: Event) => {
      if (!(e.target instanceof Node && target.current?.contains(e.target))) tap(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [tapped]);
  const [reachable, reach] = useState(false);
  useLayoutEffect(() => reach(!!body.current?.querySelector(FOCUSABLE)));
  const more = !!opened?.more,
    aside = onDemand && reachable && (any || !!p.textTarget);
  /** The control the arrow key leads from: the last one, as in a toolbar. A text field keeps its arrows. */
  const lead = () => {
    const last = [...(body.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])].at(-1);
    return last?.matches("input,textarea,select,[contenteditable]") ? undefined : last;
  };
  useLayoutEffect(() => {
    const at = aside ? lead() : undefined;
    at?.setAttribute("aria-keyshortcuts", "ArrowRight Shift+F10");
    return () => at?.removeAttribute("aria-keyshortcuts");
  });
  function walk(e: KeyboardEvent<HTMLElement>) {
    handlers.onKeyDown(e);
    if (!aside || e.defaultPrevented || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return;
    const button = e.currentTarget.querySelector<HTMLElement>(":scope > .ui-menu-more"),
      from = lead();
    const to =
      e.key === "ArrowRight" && e.target === from && !from?.closest("[aria-expanded]")
        ? button
        : (e.key === "ArrowLeft" || (e.key === "Escape" && !opened)) && e.target === button
          ? from
          : undefined;
    if (!to) return;
    e.preventDefault();
    e.stopPropagation();
    to.focus({ preventScroll: true });
  }
  return (
    <span
      ref={target}
      className="ui-menu-target"
      data-layout={p.layout ?? "row"}
      data-more={onDemand ? "on-demand" : byTap ? "by-tap" : "always"}
      data-tapped={tapped || undefined}
      {...handlers}
      onKeyDown={walk}
      onContextMenu={(e) => {
        // A long press marks words, and the button is one tap away.
        const { nativeEvent: event } = e;
        if (byTap && "pointerType" in event && event.pointerType === "touch") return;
        handlers.onContextMenu(e);
      }}
      onClick={(e) => {
        const { target: on } = e;
        if (!byTap || !(on instanceof Element) || !body.current?.contains(on)) return;
        // A tap on a link or a button is meant for that, and marked words are not to be covered.
        if (
          !on.closest("a,button,input,textarea") &&
          document.getSelection()?.isCollapsed !== false
        )
          tap(!tapped);
      }}
      onFocus={() => {
        // A press also gives focus. Only the keyboard's focus says where the person is.
        if (points) setWithin(byKeyboard());
      }}
      onBlur={(e) => {
        // On the way to the next button of the same target it stays.
        if (points && !e.currentTarget.contains(e.relatedTarget)) setWithin(false);
      }}
    >
      <span className="ui-menu-body" ref={body}>
        {p.children}
      </span>
      {p.more !== "none" && (any || p.textTarget) && (
        <button
          type="button"
          ref={attach}
          className="ui-control ui-menu-more"
          // A second stop for each row would double the way through a list. The arrow keys lead here from the row.
          tabIndex={onDemand && reachable ? -1 : tabIndex}
          aria-haspopup="menu"
          aria-label={text(p.label)}
          title={text(p.label)}
          aria-expanded={more}
          data-open={more}
          onPointerDown={(e) => e.preventDefault()}
          onClick={(e) => toggle(e.currentTarget, e.detail === 0)}
        >
          {icon("more") ?? <span aria-hidden="true">•••</span>}
        </button>
      )}
      {menu}
    </span>
  );
}

/** The list, open where it is mounted or from the button it brings. A managed list leaves closing to its peek. */
function MenuList(p: MenuTarget & { managed?: boolean; keyboard?: boolean }) {
  const { text, portal, prefs, icon, menuPolicy } = useUi(),
    effects = useEffects(),
    sheeted = useSheeted() && !!p.trigger,
    id = useId(),
    button = useRef<HTMLButtonElement>(null),
    [open, setOpen] = useState(false);
  const opener = usePart("button", "rest");
  useLayer(p.trigger && open && !sheeted ? { kind: "menu", dismiss: () => setOpen(false) } : null);
  const { items: entries } = p.managed
    ? { items: p.items }
    : decide(menuPolicy, p.surface, U.orderMenu(bind(p, effects)));
  // What the app's policy adds to a list of choices is a command.
  const choices = p.value !== undefined && new Set(p.items.map((item) => item.id));
  const checkedOf = (o: U.MenuItemProps) =>
    choices && choices.has(o.id) ? o.id === p.value : o.checked;
  // An entry that is off has nothing to show there.
  const led = entries.some((o) => o.icon !== undefined || checkedOf(o));
  function row(o: U.MenuItemProps) {
    const checked = checkedOf(o),
      name = id + o.id,
      // A finger has no keys to press.
      keys =
        o.shortcut === undefined || prefs.pointer === "coarse"
          ? undefined
          : shortcutText(o.shortcut, text);
    const props = {
      className: "ui-command",
      "data-part": o.id,
      "data-tone": o.danger ? "danger" : undefined,
      "data-inactive": !!o.disabled,
      "data-lines": o.hint ? 2 : undefined,
      disabled: !!o.disabled,
      textValue: text(o.label),
      "aria-keyshortcuts": keys?.aria,
      onSelect() {
        if (p.managed) return p.onSelect?.(o.id);
        // What lies under a sheet takes no focus before the sheet is gone.
        if (sheeted) flushSync(() => setOpen(false));
        o.run?.(NOTHING);
      },
      // A command runs when it is pressed. Letting go of the button that opened the menu is no press.
      onPointerUp: (e: { preventDefault(): void }) => e.preventDefault(),
      // The second line describes the item. As part of its name it would be read out on every arrow key.
      ...(o.hint && { "aria-labelledby": name, "aria-describedby": name + "hint" }),
    };
    const face = (
      <>
        {led && (
          <span className="ui-command-lead">
            {checked ? <Glyph icon={BASE_ICONS.check} px={16} /> : icon(o.icon, "sm")}
          </span>
        )}
        <span className="ui-command-text">
          <span id={name}>{text(o.label)}</span>
          {o.hint && (
            <span id={name + "hint"} className="ui-muted">
              {text(o.hint)}
            </span>
          )}
        </span>
        {keys && (
          <span className="ui-command-keys" aria-hidden="true">
            {keys.shown}
          </span>
        )}
      </>
    );
    return choices && choices.has(o.id) ? (
      <M.RadioItem key={o.id} {...props} value={o.id}>
        {face}
      </M.RadioItem>
    ) : checked === undefined ? (
      <M.Item key={o.id} {...props}>
        {face}
      </M.Item>
    ) : (
      <M.CheckboxItem key={o.id} {...props} checked={checked}>
        {face}
      </M.CheckboxItem>
    );
  }
  const items = U.menuGroups(entries).map((group, i) => (
    <Fragment key={group[0]?.id}>
      {i > 0 && <M.Separator className="ui-command-line" />}
      <M.Group>{group.map(row)}</M.Group>
    </Fragment>
  ));
  const content = (
    <M.Content
      {...usePart("menu", "rest", undefined, "menu")}
      loop
      aria-label={text(p.label)}
      aria-labelledby={undefined}
      align="start"
      side={p.trigger?.placement === "above" ? "top" : "bottom"}
      sideOffset={4}
      collisionPadding={8}
      style={
        p.trigger && !sheeted
          ? { maxHeight: "var(--radix-dropdown-menu-content-available-height)" }
          : undefined
      }
      onFocus={(e) => {
        const list = e.currentTarget;
        // Only on the way in: a pointer that leaves an item also puts focus back on the list.
        if (e.target !== list || list.contains(e.relatedTarget)) return;
        // A layer opened from here goes back to the button once this list is gone.
        const place = placeOf(button.current);
        if (place) openedFrom(list, [place]);
        // Choices open on the one that holds. Opened by a key, commands open on the first one that works.
        const first =
          (choices && list.querySelector<HTMLElement>('[aria-checked="true"]')) ||
          (p.keyboard && list.querySelector<HTMLElement>(".ui-command:not([data-disabled])"));
        if (!first) return;
        e.preventDefault();
        first.focus({ preventScroll: true });
      }}
      onKeyDown={(e) => {
        // The key closes this menu only, not the panel or sheet the menu was opened from.
        if (p.trigger && !sheeted && e.key === "Escape") e.stopPropagation();
      }}
      onCloseAutoFocus={(e) => {
        if (p.managed) e.preventDefault();
      }}
      // The sheet around the list decides when it closes. It also takes focus on the way in.
      {...(sheeted && { onInteractOutside: (e: { preventDefault(): void }) => e.preventDefault() })}
    >
      {choices ? <M.RadioGroup value={p.value}>{items}</M.RadioGroup> : items}
    </M.Content>
  );
  if (!entries.length && !p.managed) return <></>;
  const trigger = p.trigger && (
    <button
      {...opener}
      ref={(el) => {
        button.current = el;
        opener.ref(el);
      }}
      type="button"
      className="ui-button ui-menu-trigger"
      data-part="trigger"
      data-variant="quiet"
      data-size="sm"
      data-open={open}
      aria-label={text(p.trigger.name ?? p.trigger.label)}
      {...(sheeted && {
        "aria-haspopup": "menu",
        "aria-expanded": open,
        onClick: () => setOpen(true),
      })}
    >
      <span className="ui-short">{text(p.trigger.label)}</span>
      <Glyph icon={BASE_ICONS["chevron-down"]} px={16} />
    </button>
  );
  function close() {
    setOpen(false);
    p.onDismiss?.();
  }
  if (trigger && sheeted)
    return (
      <>
        {trigger}
        <MenuSheet label={p.label} open={open} onDismiss={close}>
          <M.Root open modal={false} onOpenChange={(next) => next || close()}>
            <div className="ui-menu-inline">{content}</div>
          </M.Root>
        </MenuSheet>
      </>
    );
  return (
    <M.Root
      open={p.trigger ? open : true}
      modal={false}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next && !p.managed) p.onDismiss?.();
      }}
    >
      {trigger ? (
        <>
          <M.Trigger asChild>{trigger}</M.Trigger>
          <M.Portal container={portal}>{content}</M.Portal>
        </>
      ) : (
        <div className="ui-menu-inline">{content}</div>
      )}
    </M.Root>
  );
}

function MenuSheet(p: { label: Label; open: boolean; onDismiss(): void; children: ReactNode }) {
  return (
    <Sheet
      title={p.label}
      kind="modal"
      open={p.open}
      size="fit"
      initialFocus="content"
      onDismiss={() => p.onDismiss()}
    >
      <div
        onKeyDown={(e) => {
          if (e.key === "Escape") p.onDismiss();
        }}
      >
        {p.children}
      </div>
    </Sheet>
  );
}

interface PeekOptions extends U.PeekProps<U.UiRegistry, ReactNode> {
  /** Where the menu was asked for, in place of the anchor. */
  point?: U.MenuPoint;
  managed?: boolean;
  keyboard?: boolean;
  /** For a press outside, in place of `onDismiss`. */
  onAway?(this: void): void;
}
export function Peek(p: PeekOptions): JSX.Element {
  return useSheeted() ? <PeekSheet {...p} /> : <PeekCard {...p} />;
}
function PeekContent(p: PeekOptions) {
  return (
    <>
      {p.preview}
      {p.items && (
        <MenuList
          managed={!!p.managed}
          keyboard={!!p.keyboard}
          label={p.label}
          items={p.items}
          onSelect={(id) => p.onSelect?.(id)}
        />
      )}
    </>
  );
}
function PeekSheet(p: PeekOptions) {
  const { text } = useUi(),
    part = usePart("peek", p.open ? "sheeted" : "closed");
  if (!p.open) return <div {...part} hidden />;
  return (
    <MenuSheet label={p.label} open onDismiss={() => p.onDismiss()}>
      <div {...part} role="group" aria-label={text(p.label)} data-variant={p.variant}>
        <PeekContent {...p} />
      </div>
    </MenuSheet>
  );
}
function PeekCard(p: PeekOptions) {
  const { text, anchors, portal, preview } = useUi(),
    [content, mount] = useState<HTMLElement | null>(null),
    part = usePart("peek", p.open ? "open" : "closed", undefined, "peek");
  const { point } = p,
    pointed = !!point && point.height === undefined;
  const { refs, floatingStyles } = useFloating({
    strategy: "fixed",
    placement: "bottom-start",
    middleware: [offset(pointed ? 0 : 4), flip(), shift({ crossAxis: true, padding: 8 })],
    whileElementsMounted: autoUpdate,
  });
  useLayer(
    p.open ? { kind: p.variant === "menu" ? "menu" : "peek", dismiss: () => p.onDismiss() } : null,
  );
  useFocusReturn(p.open, content, p.anchor);
  useLayoutEffect(() => {
    const el = anchors.get(p.anchor.id);
    refs.setReference(
      point
        ? {
            ...(el && { contextElement: el }),
            getBoundingClientRect: () => new DOMRect(point.x, point.y, 0, point.height ?? 0),
          }
        : (el ?? null),
    );
  }, [refs, anchors, p.anchor, point, p.open]);
  useLayoutEffect(() => {
    if (!p.open) return undefined;
    const local = (e: Event) =>
      !preview ||
      (e.target instanceof Element &&
        e.target.closest(".ui-scoped") === portal?.closest(".ui-scoped"));
    const away = (e: PointerEvent) => {
      if (
        local(e) &&
        e.target instanceof Node &&
        !refs.floating.current?.contains(e.target) &&
        // A press on the button that opened it closes it again by itself.
        (point || !anchors.get(p.anchor.id)?.contains(e.target))
      ) {
        if (p.onAway) p.onAway();
        else p.onDismiss();
      }
    };
    const key = (e: globalThis.KeyboardEvent) => {
      if (local(e) && e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        p.onDismiss();
      }
    };
    document.addEventListener("pointerdown", away);
    window.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("pointerdown", away);
      window.removeEventListener("keydown", key, true);
    };
  }, [refs, p, point, preview, portal, anchors]);
  return p.open && (!preview || portal) ? (
    createPortal(
      <div
        {...part}
        ref={(el) => {
          refs.setFloating(el);
          part.ref(el);
          mount(el);
        }}
        data-variant={p.variant}
        style={floatingStyles}
        role="dialog"
        aria-label={text(p.label)}
      >
        <PeekContent {...p} />
      </div>,
      portal ?? document.body,
    )
  ) : (
    <div {...part} hidden />
  );
}
