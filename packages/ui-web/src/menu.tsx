import { autoUpdate, flip, shift, useFloating } from "@floating-ui/react-dom";
import * as U from "@keel-kit/ui-contracts";
import * as M from "@radix-ui/react-dropdown-menu";
import { type JSX, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useAnchor, usePart, useUi } from "./provider.tsx";

function useEffects(): U.TextMenuEffects {
  const { menuLabel, notices } = useUi();
  function denied() {
    notices.show({ message: menuLabel("denied") });
  }
  return {
    label: menuLabel,
    copy(text, cut) {
      if (!navigator.clipboard?.writeText) return denied();
      void navigator.clipboard.writeText(text).then(cut, denied);
    },
    paste(insert) {
      if (!navigator.clipboard?.readText) return denied();
      void navigator.clipboard.readText().then(insert, denied);
    },
    changed() {
      notices.show({ message: menuLabel("changed") });
    },
  };
}

function bind(
  items: readonly U.MenuItemProps[],
  effects: U.TextMenuEffects,
  onSelect?: (id: string) => void,
): U.MenuCommand[] {
  return items.map((item) => ({
    ...item,
    run() {
      if (item.disabled) return;
      if (item.copy !== undefined) effects.copy(item.copy);
      else if (item.run) item.run();
      else onSelect?.(item.id);
    },
  }));
}

interface Invocation {
  from: HTMLElement;
  point: U.MenuPoint | null;
  text: U.TextMenuTarget | null;
}

type TargetProps = U.MenuProps<U.UiRegistry, ReactNode>;

export function Menu(p: TargetProps): JSX.Element {
  return p.children === undefined ? <MenuList {...p} /> : <Target {...p} />;
}

function Target(p: TargetProps) {
  const { text, menuPolicy, menuLabel, notices, icon } = useUi();
  const effects = useEffects();
  const [attach, anchor] = useAnchor();
  const button = useRef<HTMLButtonElement>(null);
  const [opened, open] = useState<Invocation>();
  const armed = useRef(false);
  const composing = useRef(false);

  function commands(target: U.TextMenuTarget | null) {
    const defaults = bind(p.items, effects, (id) => p.onSelect?.(id));
    if (p.textTarget) {
      defaults.unshift(
        ...U.textMenuCommands(target, effects).filter(
          (command) => !defaults.some(({ id }) => id === command.id),
        ),
      );
      defaults.push({
        id: "native",
        label: menuLabel("native"),
        run() {
          armed.current = true;
          notices.show({ message: menuLabel("armed") });
        },
      });
    }
    const selected = menuPolicy?.(p.surface ?? "object", defaults) ?? defaults;
    return {
      native: selected === "native",
      items: selected === "native" ? defaults : selected,
    };
  }
  function show(from: HTMLElement, point: U.MenuPoint | null, more: boolean) {
    if (composing.current) return false;
    const snapshot = p.textTarget?.() ?? null;
    const set = commands(snapshot);
    if ((!more && set.native) || !set.items.length) return false;
    armed.current = false;
    p.onTarget?.(point);
    open({ from, point, text: p.onTarget ? (p.textTarget?.() ?? null) : snapshot });
    return true;
  }
  function dismiss() {
    open(undefined);
    if (opened) {
      if (opened.text?.valid()) opened.text.focus();
      else if (opened.from.isConnected) opened.from.focus({ preventScroll: true });
    }
    p.onDismiss?.();
  }
  const enabled = commands(opened?.text ?? null).items;
  return (
    <span
      className="ui-menu-target"
      data-layout={p.layout ?? "row"}
      onCompositionStart={() => {
        composing.current = true;
      }}
      onCompositionEnd={() => {
        composing.current = false;
      }}
      onContextMenu={(e) => {
        if (
          e.defaultPrevented ||
          !(e.target instanceof Element) ||
          e.target.closest(".ui-menu-target") !== e.currentTarget
        )
          return;
        e.stopPropagation();
        if (e.shiftKey || armed.current) {
          armed.current = false;
          return;
        }
        const from =
          e.target.closest<HTMLElement>(
            "button, input, textarea, a, [tabindex], [contenteditable]",
          ) ?? button.current;
        if (from && show(from, { x: e.clientX, y: e.clientY }, false)) e.preventDefault();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") armed.current = false;
        if (e.defaultPrevented || !U.menuShortcut(e)) return;
        if (
          !(e.target instanceof HTMLElement) ||
          e.target.closest(".ui-menu-target") !== e.currentTarget
        )
          return;
        e.stopPropagation();
        if (show(e.target, null, false)) e.preventDefault();
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) armed.current = false;
      }}
    >
      <span className="ui-menu-body">{p.children}</span>
      {enabled.length > 0 && (
        <button
          type="button"
          ref={(node) => {
            button.current = node;
            attach(node);
          }}
          className="ui-control ui-menu-more"
          aria-haspopup="menu"
          aria-label={text(p.label)}
          title={text(p.label)}
          aria-expanded={!!opened}
          data-open={!!opened}
          onPointerDown={(e) => e.preventDefault()}
          onClick={(e) => {
            if (opened) dismiss();
            else show(e.currentTarget, null, true);
          }}
        >
          {icon("more") ?? <span aria-hidden="true">•••</span>}
        </button>
      )}
      {opened && enabled.length > 0 && (
        <Peek
          managed
          variant="menu"
          open
          anchor={anchor}
          {...(opened.point && { point: opened.point })}
          label={p.label}
          items={enabled}
          onDismiss={dismiss}
          onSelect={(id) => {
            const item = enabled.find((candidate) => candidate.id === id);
            const stale = opened.text && !opened.text.valid();
            dismiss();
            if (stale) effects.changed();
            else if (item && !item.disabled) item.run();
          }}
        />
      )}
    </span>
  );
}

function MenuList(p: TargetProps & { bound?: boolean }) {
  const { text, icon } = useUi();
  const effects = useEffects();
  const entries = p.bound ? p.items : bind(p.items, effects, (id) => p.onSelect?.(id));
  return (
    <div className="ui-menu-list">
      <M.Root
        open
        modal={false}
        onOpenChange={(open) => {
          if (!open && !p.bound) p.onDismiss?.();
        }}
      >
        <M.Content
          {...usePart("menu", "rest", undefined, "menu")}
          aria-label={text(p.label)}
          onCloseAutoFocus={(e) => {
            if (p.bound) e.preventDefault();
          }}
        >
          {entries.map((o) => (
            <M.Group key={o.id}>
              {o.section && <M.Label className="ui-muted">{text(o.section)}</M.Label>}
              <M.Item
                className="ui-command"
                data-part={o.id}
                data-tone={o.danger ? "danger" : undefined}
                disabled={!!o.disabled}
                data-inactive={!!o.disabled}
                onSelect={() => (p.bound ? p.onSelect?.(o.id) : o.run?.())}
              >
                {icon(o.icon)}
                {text(o.label)}
                {o.checked ? " ✓" : ""}
              </M.Item>
            </M.Group>
          ))}
        </M.Content>
      </M.Root>
    </div>
  );
}

export function Peek(p: U.PeekProps<U.UiRegistry, ReactNode> & { managed?: boolean }): JSX.Element {
  const { text, form, anchors, portal, preview } = useUi(),
    phone = form === "phone",
    part = usePart("peek", !p.open ? "closed" : phone ? "sheeted" : "open", undefined, "peek");
  const { refs, floatingStyles } = useFloating({
    strategy: "fixed",
    placement: "bottom-start",
    middleware: [flip(), shift({ crossAxis: true })],
    whileElementsMounted: autoUpdate,
  });
  const point = p.point;
  useLayoutEffect(() => {
    const el = anchors.get(p.anchor.id);
    refs.setReference(
      point
        ? {
            ...(el && { contextElement: el }),
            getBoundingClientRect: () => new DOMRect(point.x, point.y, 0, 0),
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
        !anchors.get(p.anchor.id)?.contains(e.target)
      )
        p.onDismiss();
    };
    const key = (e: KeyboardEvent) => {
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
  }, [refs, p, preview, portal, anchors]);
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
          <MenuList
            bound={!!p.managed}
            label={p.label}
            items={p.items}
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
