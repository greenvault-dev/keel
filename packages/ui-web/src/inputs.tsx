import * as U from "@keel-kit/ui-contracts";
import {
  Fragment,
  type JSX,
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Menu } from "./menu.tsx";
import { usePart, useUi } from "./provider.tsx";

function TextActions(p: {
  surface: string;
  control(): HTMLElement | null | undefined;
  change(value: string): void;
  children: ReactNode;
}) {
  const { menuLabel } = useUi();
  function capture(): U.TextMenuTarget | null {
    const field = p.control();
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
        field.setRangeText(next, from, to, "end");
        p.change(field.value);
      },
      selectAll: () => field.select(),
      focus: () => field.focus({ preventScroll: true }),
    };
  }
  return (
    <Menu surface={p.surface} label={menuLabel("more")} items={[]} textTarget={capture}>
      {p.children}
    </Menu>
  );
}

export function Field(p: U.FieldProps): JSX.Element {
  const { text } = useUi(),
    [focused, focus] = useState(false),
    id = useId();
  const editor = useRef<HTMLLabelElement>(null);
  const focusOnMount = "focusOnMount" in p && p.focusOnMount;
  useLayoutEffect(() => {
    if (focusOnMount) editor.current?.control?.focus();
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
  const control = (
    <label ref={editor} className="ui-stack">
      {text(p.label)}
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
      <span id={id} className="ui-muted" data-tone={p.error ? "danger" : undefined}>
        {text(p.error ?? p.help)}
      </span>
    </label>
  );
  return p.kind === "select" || p.disabled ? (
    control
  ) : (
    <TextActions surface="field" control={() => editor.current?.control} change={change}>
      {control}
    </TextActions>
  );
}
export function Search(p: U.SearchProps): JSX.Element {
  const { text } = useUi();
  const field = useRef<HTMLInputElement>(null);
  const part = usePart(
    "search",
    p.empty ? "empty" : p.query ? "querying" : p.open ? "open" : "rest",
  );
  return (
    <div className="ui-inline">
      <TextActions
        surface="search"
        control={() => field.current}
        change={(value) => p.onQuery(value)}
      >
        <input
          {...part}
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
            if (e.key === "Escape") p.onClose?.();
          }}
        />
      </TextActions>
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
        <button type="button" className="ui-control" onClick={() => p.onClose?.()}>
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
  return (
    <div
      {...usePart(tabs ? "tabs" : "segmented", disabled ? "disabled" : "rest")}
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
}
export function Composer(p: U.ComposerProps): JSX.Element {
  const { prefs, text, theme } = useUi(),
    ref = useRef<HTMLTextAreaElement>(null),
    retainDraft = useRef(false);
  useLayoutEffect(() => {
    p.focusRef?.(() => ref.current?.focus());
    return () => p.focusRef?.(null);
  }, [p.focusRef]);
  const blocked = p.state === "offline" || p.state === "deciding",
    working = p.state === "working";
  const ready = !blocked && (!!p.value.trim() || !!p.hasAttachments);
  const sendLabel = p.sendLabel ? text(p.sendLabel) : working && p.onQueue ? "Queue" : "Send";
  const send = () => {
    if (ready) {
      if (working && p.onQueue) p.onQueue(p.value);
      else p.onSend(p.value);
    }
  };
  return (
    <div
      {...usePart("composer", p.state ?? (p.value ? "typing" : "idle"))}
      role="group"
      aria-label={text(p.label)}
    >
      {p.onAttach && (
        <button
          type="button"
          className="ui-control"
          data-part="attach"
          aria-label="Attach"
          onClick={() => p.onAttach?.()}
        >
          ＋
        </button>
      )}
      <TextActions
        surface="composer"
        control={() => ref.current}
        change={(value) => p.onChange(value)}
      >
        <textarea
          ref={ref}
          rows={1}
          className="ui-draft"
          onFocus={() => p.onFocusChange?.(true)}
          onBlur={() => p.onFocusChange?.(false)}
          data-part="draft"
          aria-label={text(p.label)}
          placeholder={text(p.placeholder)}
          value={p.value}
          onChange={(e) => p.onChange(e.target.value)}
          onKeyDown={(e) => {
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
      </TextActions>
      {p.queued ? <span className="ui-badge">{p.queued}</span> : null}
      {working && p.onStop && (
        <button
          type="button"
          className="ui-control"
          aria-label={p.stopLabel ? text(p.stopLabel) : "Stop"}
          data-part="stop"
          onClick={() => p.onStop?.()}
        >
          ■
        </button>
      )}
      <button
        className="ui-send"
        data-part="send"
        type="button"
        disabled={!ready}
        aria-label={sendLabel}
        onPointerDown={(event) => {
          // Some installed browsers still blur while synthesizing a click after a sheet closes.
          retainDraft.current =
            event.isPrimary &&
            event.button === 0 &&
            ref.current === event.currentTarget.ownerDocument.activeElement;
          if (retainDraft.current) event.preventDefault();
        }}
        onPointerCancel={() => {
          retainDraft.current = false;
        }}
        onClick={(event) => {
          // Restore only a completed pointer activation. Keyboard activation keeps its own focus.
          if (retainDraft.current && event.detail > 0) ref.current?.focus({ preventScroll: true });
          retainDraft.current = false;
          send();
        }}
      >
        {theme.recipes.composer.send === "text" ? sendLabel : "↑"}
      </button>
    </div>
  );
}
export function Notice<R extends U.UiRegistry>(
  p: U.NoticeProps<R> & { iconNode: ReactNode },
): JSX.Element {
  const { clock, scheduler, text } = useUi(),
    id = useId(),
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
      destructive: !!p.destructive,
      ...(p.placement === "toast" ? {} : { ms: null }),
    });
    const cancel = scheduler.request(() => set((s) => (s === "entering" ? "rest" : s)));
    return () => {
      cancel();
      timer.current();
      state.current = U.NOTICE_NONE;
    };
  }, [p.placement, p.destructive, clock, scheduler, id]);
  const hold = (cause: U.NoticeHold, on: boolean) =>
    dispatch({ type: "hold", id, now: clock.now(), hold: cause, on });
  return (
    <div
      {...usePart("notice", phase, undefined, "notice")}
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
      {p.iconNode}
      <strong>{text(p.title)}</strong>
      {text(p.message)}
      {p.action && (
        <button type="button" className="ui-control" onClick={() => p.action?.onPress()}>
          {text(p.action.label)}
        </button>
      )}
      {p.dismissible && (
        <button
          type="button"
          className="ui-control"
          data-part="dismiss"
          aria-label="Dismiss"
          onClick={() => dispatch({ type: "dismiss", id })}
        >
          ×
        </button>
      )}
    </div>
  );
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
