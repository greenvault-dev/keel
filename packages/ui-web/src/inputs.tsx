import { msg } from "@keel-kit/copy";
import { BASE_ICONS } from "@keel-kit/icons";
import * as U from "@keel-kit/ui-contracts";
import {
  Fragment,
  type JSX,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { focusLost, selectValue } from "./focus.ts";
import { Glyph } from "./glyph.tsx";
import { useMenuTarget } from "./menu.tsx";
import { PageSpace } from "./page-frame.tsx";
import { usePart, useUi } from "./provider.tsx";
import { useToastPlace } from "./toast.ts";

type TextControl = HTMLInputElement | HTMLTextAreaElement;
/** The commands of a text control, for the right mouse button and the keyboard. It has no button for them. */
function useTextMenu(
  surface: U.TextSurface,
  control: () => HTMLElement | null | undefined,
  change: (value: string) => void,
) {
  function capture(): U.TextMenuTarget | null {
    const field = control();
    if (
      !(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) ||
      field.disabled
    )
      return null;
    const { selectionStart: from, selectionEnd: to, value, readOnly } = field;
    if (from === null || to === null) return null;
    return {
      selected: value.slice(from, to),
      readOnly,
      valid: () =>
        field.isConnected &&
        !field.disabled &&
        field.readOnly === readOnly &&
        field.value === value &&
        field.selectionStart === from &&
        field.selectionEnd === to,
      replace(next) {
        field.focus({ preventScroll: true });
        field.setSelectionRange(from, to);
        // Only the browser's own editing command can be undone afterwards.
        if (edit(next ? "insertText" : "delete", next)) return;
        field.setRangeText(next, from, to, "end");
        change(field.value);
      },
      selectAll: () => field.select(),
      focus: () => field.focus({ preventScroll: true }),
      undo: historyStep(field, "undo"),
      redo: historyStep(field, "redo"),
    };
  }
  return useMenuTarget({ surface, label: U.uiWord("more"), items: [], textTarget: capture });
}
/** Runs one of the browser's editing commands on the focused control. Nothing newer keeps its undo history. */
function edit(command: "insertText" | "delete" | "undo" | "redo", text?: string): boolean {
  return document.execCommand(command, false, text);
}
function historyStep(field: TextControl, command: "undo" | "redo") {
  if (document.activeElement !== field || !document.queryCommandEnabled(command)) return null;
  return () => {
    field.focus({ preventScroll: true });
    edit(command);
  };
}

export function Field(p: U.FieldProps): JSX.Element {
  const { text } = useUi(),
    [focused, focus] = useState(false),
    id = useId();
  const editor = useRef<HTMLLabelElement>(null);
  const focusOnMount = "focusOnMount" in p && p.focusOnMount,
    limit = "maxLength" in p ? p.maxLength : undefined,
    // The browser takes no more characters and says nothing about it.
    full = limit !== undefined && p.value.length >= limit;
  useLayoutEffect(() => {
    if (!focusOnMount) return;
    editor.current?.control?.focus();
    selectValue();
  }, [focusOnMount]);
  const part = usePart(
    "field",
    p.disabled
      ? "disabled"
      : p.readOnly
        ? "readonly"
        : p.error
          ? "error"
          : focused
            ? "focused"
            : p.value.length
              ? "filled"
              : "rest",
    p.anchor,
  );
  const props = {
    ...part,
    "data-kind": p.kind ?? "text",
    "data-size": p.size,
    maxLength: limit,
    "aria-label": text(p.label),
    "aria-invalid": !!p.error,
    "aria-describedby": id,
    placeholder: text(p.placeholder),
    disabled: p.disabled,
    readOnly: p.readOnly,
    onFocus: () => focus(true),
    onBlur: () => focus(false),
  };
  function change(value: string) {
    if (p.kind === "tags") p.onChange?.(value.split(","));
    else if (p.kind !== "select") {
      p.onInput?.(value);
      p.onChange?.(value);
    }
  }
  const menu = useTextMenu("field", () => editor.current?.control, change);
  const control = (
    <label ref={editor} className="ui-stack" {...menu.handlers}>
      {!p.labelHidden && text(p.label)}
      {p.kind === "select" ? (
        <select
          {...props}
          disabled={p.disabled || p.readOnly}
          value={p.value}
          onChange={(e) => p.onChange?.(e.target.value)}
        >
          {p.options.map((o) => (
            <option key={o.value} value={o.value} disabled={o.disabled}>
              {text(o.label)}
            </option>
          ))}
        </select>
      ) : p.kind === "tags" ? (
        <input {...props} value={p.value.join(",")} onChange={(e) => change(e.target.value)} />
      ) : p.kind === "multiline" ? (
        <textarea
          {...props}
          value={p.value}
          onChange={(e) => change(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) p.onSubmit?.(p.value);
          }}
        />
      ) : (
        <input
          {...props}
          value={p.value}
          onChange={(e) => change(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing && p.onSubmit) {
              e.preventDefault();
              p.onSubmit(p.value);
            }
          }}
        />
      )}
      <span
        id={id}
        className="ui-muted ui-help"
        data-tone={p.error ? "danger" : undefined}
        aria-live="polite"
      >
        {text(p.error ?? (full ? msg(U.uiCopy, "limit", { n: limit }) : p.help))}
      </span>
    </label>
  );
  return (
    <>
      {control}
      {menu.menu}
    </>
  );
}
export function Search(p: U.SearchProps): JSX.Element {
  const { text } = useUi();
  const field = useRef<HTMLInputElement>(null);
  const part = usePart(
    "search",
    p.empty ? "empty" : p.query ? "querying" : p.open ? "open" : "rest",
  );
  const menu = useTextMenu(
    "search",
    () => field.current,
    (value) => p.onQuery(value),
  );
  return (
    <div className="ui-inline">
      <input
        {...part}
        {...menu.handlers}
        ref={(el) => {
          field.current = el;
          part.ref(el);
        }}
        type="search"
        aria-label={text(p.label)}
        value={p.query}
        placeholder={text(p.placeholder)}
        onChange={(e) => p.onQuery(e.target.value)}
        onKeyDown={(e) => {
          menu.handlers.onKeyDown(e);
          if (e.key === "Escape") p.onClose?.();
        }}
      />
      {menu.menu}
      {p.scopes && (
        <select
          className="ui-field"
          aria-label={text(p.label)}
          value={p.scope}
          onChange={(e) => p.onScope?.(e.target.value)}
        >
          {p.scopes.map((o) => (
            <option key={o.value} value={o.value} disabled={o.disabled}>
              {text(o.label)}
            </option>
          ))}
        </select>
      )}
      {p.open && p.onClose && (
        <button
          type="button"
          className="ui-control"
          aria-label={text(U.uiWord("close"))}
          onClick={() => p.onClose?.()}
        >
          ×
        </button>
      )}
    </div>
  );
}
export function ChoiceStrip<R extends U.UiRegistry>(
  p: (U.SegmentedProps<R> | U.TabsProps) & { icon(id?: string): ReactNode },
): JSX.Element {
  const { text } = useUi(),
    tabs = "tabs" in p,
    disabled = !tabs && p.disabled;
  const items = tabs ? p.tabs : p.options.map((o) => ({ ...o, id: o.value })),
    refs = useRef<Array<HTMLButtonElement | null>>([]);
  const strip = (
    <div
      {...usePart(tabs ? "tabs" : "segmented", disabled ? "disabled" : "rest")}
      data-size={tabs ? undefined : p.size}
      role="tablist"
      aria-label={text(p.label)}
    >
      {items.map((o, i) => (
        <Fragment key={o.id}>
          <button
            className="ui-tab"
            type="button"
            role="tab"
            data-part={o.disabled ? "disabled" : o.id === p.value ? "selected" : "tab"}
            data-state={o.disabled ? "disabled" : o.id === p.value ? "selected" : "rest"}
            aria-selected={o.id === p.value}
            disabled={disabled || o.disabled}
            ref={(n) => {
              refs.current[i] = n;
            }}
            tabIndex={o.id === p.value ? 0 : -1}
            onClick={() => p.onChange?.(o.id)}
            onKeyDown={(e) => {
              const next = U.roving({
                key: e.key,
                index: i,
                orientation: "horizontal",
                wrap: true,
                disabled: items.map((x) => !!x.disabled),
                dir: getComputedStyle(e.currentTarget).direction === "rtl" ? "rtl" : "ltr",
              });
              if (next !== null) {
                e.preventDefault();
                refs.current[next]?.focus();
                refs.current[next]?.click();
              }
              if (e.key === "Delete" && tabs && "closable" in o && o.closable) p.onClose?.(o.id);
            }}
          >
            {"icon" in o && p.icon(o.icon)}
            {text(o.label)}
          </button>
          {tabs && "closable" in o && o.closable && (
            <button
              type="button"
              data-part="close"
              className="ui-control"
              disabled={o.disabled}
              aria-label={text(o.label)}
              onClick={() => p.onClose?.(o.id)}
            >
              ×
            </button>
          )}
        </Fragment>
      ))}
    </div>
  );
  if (tabs || !p.labelled) return strip;
  return (
    <div className="ui-setting">
      <span aria-hidden>{text(p.label)}</span>
      {strip}
    </div>
  );
}
export function Composer(p: U.ComposerProps<ReactNode>): JSX.Element {
  const { prefs, text, theme } = useUi(),
    [focused, focus] = useState(false),
    ref = useRef<HTMLTextAreaElement>(null),
    stopHeld = useRef(false),
    retainDraft = useRef(false);
  useLayoutEffect(() => {
    p.focusRef?.(() => ref.current?.focus());
    return () => p.focusRef?.(null);
  }, [p.focusRef]);
  const blocked = p.state === "offline" || p.state === "deciding",
    working = p.state === "working";
  const ready = !blocked && (!!p.value.trim() || !!p.hasAttachments);
  const sendLabel = text(U.uiWord(working && p.onQueue ? "queue" : "send"));
  const send = () => {
    if (ready && p.paused !== "send") {
      if (working && p.onQueue) p.onQueue(p.value);
      else p.onSend(p.value);
    }
  };
  // Some installed browsers still blur while synthesizing a click after a sheet closes. A press on a button of the
  // composer leaves the focus in the draft, so that a phone keeps its keyboard.
  const pointer = {
    onPointerDown(event: PointerEvent<HTMLButtonElement>) {
      retainDraft.current =
        event.isPrimary &&
        event.button === 0 &&
        ref.current === event.currentTarget.ownerDocument.activeElement;
      if (retainDraft.current) event.preventDefault();
    },
    onPointerCancel() {
      retainDraft.current = false;
    },
  };
  /** Restores only a completed pointer activation. The keyboard keeps its own focus. */
  function retain(event: MouseEvent) {
    if (retainDraft.current && event.detail > 0) ref.current?.focus({ preventScroll: true });
    retainDraft.current = false;
  }
  const stops = working && !!p.onStop;
  useLayoutEffect(() => {
    // Stop goes away with the work. The message field takes over from it.
    if (!stops && stopHeld.current && focusLost()) ref.current?.focus({ preventScroll: true });
    if (!stops) stopHeld.current = false;
  }, [stops]);
  const attach = p.onAttach && (
    <button
      type="button"
      className="ui-control"
      data-part="attach"
      aria-label={text(U.uiWord("attach"))}
      onClick={() => p.onAttach?.()}
    >
      ＋
    </button>
  );
  const buttons = (
    <>
      {p.queued ? <span className="ui-badge">{p.queued}</span> : null}
      {stops && (
        <button
          type="button"
          className="ui-send"
          aria-label={text(U.uiWord("stop"))}
          data-part="stop"
          // With a message ready, Send is the button at the end and Stop stands quietly beside it.
          data-beside={ready || undefined}
          aria-disabled={p.paused === "stop" || undefined}
          data-state={p.paused === "stop" ? "disabled" : undefined}
          {...pointer}
          onFocus={(event) => {
            stopHeld.current = event.currentTarget.matches(":focus-visible");
          }}
          onBlur={() => {
            stopHeld.current = false;
          }}
          onClick={(event) => {
            retain(event);
            if (p.paused !== "stop") p.onStop?.();
          }}
        >
          <Glyph icon={BASE_ICONS.stop} px={20} />
        </button>
      )}
      {(ready || !stops) && (
        <button
          className="ui-send"
          data-part="send"
          type="button"
          disabled={!ready}
          aria-disabled={p.paused === "send" || undefined}
          data-state={p.paused === "send" ? "disabled" : undefined}
          aria-label={sendLabel}
          {...pointer}
          onClick={(event) => {
            retain(event);
            send();
          }}
        >
          {theme.recipes.composer.send === "text" ? sendLabel : "↑"}
        </button>
      )}
    </>
  );
  const controls = !!p.controls;
  const menu = useTextMenu(
    "composer",
    () => ref.current,
    (value) => p.onChange(value),
  );
  // The draft keeps its place among the children, so controls that arrive while someone writes leave it mounted.
  return (
    <div
      {...usePart("composer", p.state ?? (p.value ? "typing" : "idle"))}
      role="group"
      aria-label={text(p.label)}
      data-controls={controls || undefined}
      data-focused={focused || undefined}
    >
      {!controls && attach}
      <textarea
        ref={ref}
        rows={1}
        className="ui-draft"
        {...menu.handlers}
        onFocus={() => {
          focus(true);
          p.onFocusChange?.(true);
        }}
        onBlur={() => {
          focus(false);
          p.onFocusChange?.(false);
        }}
        data-part="draft"
        aria-label={text(p.label)}
        placeholder={text(p.placeholder)}
        value={p.value}
        onChange={(e) => p.onChange(e.target.value)}
        onKeyDown={(e) => {
          menu.handlers.onKeyDown(e);
          if (e.key !== "Enter") return;
          const before = p.value.slice(0, e.currentTarget.selectionStart);
          const result = U.composerReturn({
            composition: e.nativeEvent.isComposing ? "composing" : "idle",
            keyboard: prefs.pointer === "coarse" ? "touch" : "hardware",
            sendKey: p.sendKey ?? "return",
            modifier: U.returnModifier(e),
            caret:
              before.split("```").length % 2 === 0 ||
              /(?:^|\n)\s*(?:[-*]|\d+\.) [^\n]*$/.test(before)
                ? "block"
                : "text",
          });
          if (result === "send") {
            e.preventDefault();
            send();
          }
        }}
      />
      {controls ? (
        <div className="ui-composer-row">
          {attach}
          <div className="ui-composer-controls">{p.controls}</div>
          {buttons}
        </div>
      ) : (
        buttons
      )}
      {menu.menu}
    </div>
  );
}
const TONE_ICONS = {
  neutral: "info",
  info: "info",
  success: "check-circle",
  warning: "warning",
  danger: "error",
} as const satisfies Record<
  NonNullable<U.NoticeProps<U.UiRegistry>["tone"]>,
  keyof typeof BASE_ICONS
>;
export function Notice<R extends U.UiRegistry>(
  p: U.NoticeProps<R> & { iconNode: ReactNode },
): JSX.Element {
  const { clock, scheduler, text } = useUi(),
    page = useContext(PageSpace),
    id = useId(),
    part = usePart("notice", "rest", undefined, "notice"),
    box = useRef<HTMLElement | null>(null),
    state = useRef(U.NOTICE_NONE),
    timer = useRef<() => void>(() => {}),
    [phase, set] = useState("entering");
  const callback = useRef((reason: U.NoticeDismissReason) => p.onDismiss?.(reason));
  callback.current = (reason) => p.onDismiss?.(reason);
  function dispatch(event: U.NoticeEvent) {
    const step = U.noticeReducer(state.current, event);
    state.current = step.state;
    for (const f of step.effects) {
      timer.current();
      if (f.type === "timer")
        timer.current = clock.setTimeout(
          () => dispatch({ type: "timeout", id, timer: f.timer }),
          f.ms,
        );
      if (f.type === "dismiss") {
        set("leaving");
        callback.current?.(f.reason);
      }
    }
  }
  useLayoutEffect(() => {
    dispatch({
      type: "show",
      id,
      now: clock.now(),
      action: !!p.action || !!p.other,
      ...(p.placement === "toast" ? {} : { ms: null }),
    });
    const cancel = scheduler.request(() => set((s) => (s === "entering" ? "rest" : s)));
    return () => {
      cancel();
      timer.current();
      state.current = U.NOTICE_NONE;
    };
  }, [p.placement, clock, scheduler, id]);
  const hold = (cause: U.NoticeHold, on: boolean) =>
    dispatch({ type: "hold", id, now: clock.now(), hold: cause, on });
  useToastPlace(box, p.placement === "toast", (on) => hold("covered", on));
  const notice = (
    <div
      {...part}
      data-state={phase}
      ref={(el) => {
        box.current = el;
        part.ref(el);
      }}
      role={p.tone === "danger" ? "alert" : "status"}
      data-tone={p.tone}
      data-placement={p.placement}
      onMouseEnter={() => hold("hover", true)}
      onMouseLeave={() => hold("hover", false)}
      onFocus={() => hold("focus", true)}
      onBlur={() => hold("focus", false)}
      onKeyDown={(e) => {
        if (e.key === "Escape" && p.dismissible) dispatch({ type: "dismiss", id });
      }}
    >
      {p.iconNode ?? <Glyph icon={BASE_ICONS[TONE_ICONS[p.tone ?? "neutral"]]} px={18} />}
      <span className="ui-notice-text">
        {p.title && <strong>{text(p.title)} </strong>}
        {text(p.message)}
      </span>
      {[p.other, p.action].map(
        (action, i) =>
          action && (
            <button key={i} type="button" className="ui-control" onClick={() => action.onPress()}>
              {text(action.label)}
            </button>
          ),
      )}
      {p.dismissible && (
        <button
          type="button"
          className="ui-control"
          data-part="dismiss"
          aria-label={text(U.uiWord("dismiss"))}
          title={text(U.uiWord("dismiss"))}
          onClick={() => dispatch({ type: "dismiss", id })}
        >
          <Glyph icon={BASE_ICONS.close} px={18} />
        </button>
      )}
    </div>
  );
  return p.placement === "page" && page?.notices ? createPortal(notice, page.notices) : notice;
}
export function FileDrop(p: U.FileDropProps): JSX.Element {
  const { text } = useUi(),
    [over, set] = useState(false),
    input = useRef<HTMLInputElement>(null),
    off = p.disabled || p.busy;
  function accept(list: FileList | null) {
    set(false);
    if (!list || off) return;
    const files = Array.from(list).filter(
      (f) =>
        !p.accept?.length ||
        p.accept.some((a) =>
          a.startsWith(".")
            ? f.name.toLowerCase().endsWith(a.toLowerCase())
            : a.endsWith("/*")
              ? f.type.startsWith(a.slice(0, -1))
              : f.type === a,
        ),
    );
    if (files.length)
      p.onFiles(
        (p.multiple ? files : files.slice(0, 1)).map((blob) => ({
          name: blob.name,
          type: blob.type,
          size: blob.size,
          blob,
        })),
      );
  }
  return (
    <>
      <input
        hidden
        type="file"
        ref={input}
        accept={p.accept?.join(",")}
        multiple={p.multiple}
        disabled={off}
        onChange={(e) => {
          accept(e.target.files);
          e.target.value = "";
        }}
      />
      <button
        {...usePart(
          "file-drop",
          p.disabled ? "disabled" : p.busy ? "busy" : p.error ? "error" : over ? "over" : "rest",
        )}
        type="button"
        disabled={off}
        onDragOver={(e) => {
          e.preventDefault();
          set(true);
        }}
        onDragLeave={() => set(false)}
        onDrop={(e) => {
          e.preventDefault();
          accept(e.dataTransfer.files);
        }}
        onClick={() => input.current?.click()}
      >
        {text(p.label)} {text(p.error)}
      </button>
    </>
  );
}
