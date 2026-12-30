import { BASE_ICONS, type IconGlyph } from "@keel-kit/icons";
import * as U from "@keel-kit/ui-contracts";
import {
  type CSSProperties,
  Fragment,
  type JSX,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { controlsAfter, focusLost } from "./focus.ts";
import { Frame } from "./frame.ts";
import { Row, Sash, useOff, usePress } from "./gesture.tsx";
import { Glyph } from "./glyph.tsx";
import { ChoiceStrip, Composer, Field, FileDrop, Notice, Search } from "./inputs.tsx";
import { Drawer, Popover, popoverId, Sheet, ShellFrame } from "./layers.tsx";
import { Menu, Peek } from "./menu.tsx";
import {
  type Choice,
  type Notices,
  Provider,
  type UiProviderProps,
  useAnchor,
  useLayer,
  usePart,
  useUi,
} from "./provider.tsx";
import { Bar, Page, Section, useNarrow, VirtualList } from "./scroll.tsx";
import { useTabStop } from "./tab-stop.ts";

export type WebUi<R extends U.UiRegistry> = U.PrimitiveComponents<R, ReactNode> & {
  UiProvider: (p: UiProviderProps) => JSX.Element;
  ShellFrame: (p: U.ShellFrameProps<ReactNode>) => JSX.Element;
  useReducedMotion(): boolean;
  useThemeChoice(): Choice;
  useAnchor: typeof useAnchor;
  useAnchorActions(): U.Highlighter;
  useNotices(): Notices;
  /** Whether the Bar around this has moved to two lines. What stands in it can then say the same in less room. */
  useNarrow(): boolean;
  /** Whether a finger points, so there is no keyboard to give a hint about. */
  useTouch(): boolean;
  /** Lets Back close a layer you draw yourself. Sheets, drawers, menus and popovers do this on their own. */
  useLayer(layer: Omit<U.Layer, "id"> | null): void;
};
function color(c?: U.EntityColor) {
  return c ? ("hex" in c ? c.hex : "var(--ui-series-" + (c.series + 1) + ")") : undefined;
}
const BASE_GLYPHS: Readonly<Record<string, IconGlyph>> = BASE_ICONS;
function space(n = 2) {
  return "var(--ui-space-" + n + ")";
}
/** Most content is there at once. The words for the rest wait a moment, also for a screen reader. */
function Late({ children }: { children: ReactNode }) {
  const { preview } = useUi(),
    ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (preview) return undefined;
    const wait = ref.current?.animate({ visibility: ["hidden", "hidden"] }, 400);
    return () => wait?.cancel();
  }, [preview]);
  return <span ref={ref}>{children}</span>;
}
/** Words for something that is happening now. Light passes over them, unless the person asked for less motion. */
function CardTitle({ text, moving }: { text: string | undefined; moving: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (!moving) return undefined;
    const sweep = ref.current?.animate(
      { backgroundPosition: ["100% 0", "-25% 0"] },
      { duration: 1800, iterations: Infinity },
    );
    return () => sweep?.cancel();
  }, [moving]);
  return (
    <span ref={ref} className="ui-card-title">
      {text}
    </span>
  );
}
/** Progress as small as an icon. Without a value a part of it turns, unless the person asked for less motion. */
function Ring({
  label,
  value,
  ref: part,
  ...rest
}: ReturnType<typeof usePart> & { label: string; value: number | undefined }) {
  const { prefs } = useUi(),
    ref = useRef<HTMLSpanElement>(null),
    turning = value === undefined && !prefs.reducedMotion;
  const share: CSSProperties & Record<`--${string}`, number> = { "--ui-share": value ?? RING_PART };
  useLayoutEffect(() => {
    if (!turning) return undefined;
    const turn = ref.current?.animate({ rotate: ["0turn", "1turn"] }, TURN);
    return () => turn?.cancel();
  }, [turning]);
  return (
    <span
      {...rest}
      ref={(node) => {
        ref.current = node;
        part(node);
      }}
      role="progressbar"
      data-shape="ring"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={1}
      aria-valuenow={value}
      style={share}
    />
  );
}
const TURN = { duration: 1000, iterations: Infinity };
/** How much of a ring is drawn while the amount is unknown. */
const RING_PART = 0.25;
export function createUi<const R extends U.UiRegistry>(registry: R): WebUi<R> {
  function glyph(id?: string, size?: string) {
    // The renderer's own commands name icons of the base set, which a registry may leave out.
    const icon = id && (registry.icons.glyphs[id] ?? BASE_GLYPHS[id]);
    return icon ? <Glyph icon={icon} px={size === "sm" ? 16 : size === "lg" ? 28 : 20} /> : null;
  }
  const parts = {
    Text(p) {
      const { text } = useUi(),
        role = p.role ?? "body",
        heading = role.startsWith("title") || role === "display";
      return (
        <span
          {...usePart("text", "rest")}
          data-role={role}
          role={heading ? "heading" : undefined}
          aria-level={heading ? (p.level ?? 2) : undefined}
          style={{
            fontFamily: "var(--ui-text-" + role + "-font)",
            fontWeight: "var(--ui-text-" + role + "-weight)",
            fontSize: "var(--ui-text-" + role + "-size)",
            lineHeight: "var(--ui-text-" + role + "-line)",
          }}
        >
          {text(p.text)}
          {p.children}
        </span>
      );
    },
    Icon(p) {
      const { text } = useUi();
      return (
        <span
          {...usePart("icon", "rest")}
          role={p.label ? "img" : undefined}
          aria-hidden={!p.label}
          aria-label={text(p.label)}
        >
          {glyph(p.icon, p.size)}
        </span>
      );
    },
    Stack(p) {
      return (
        <div
          {...usePart("stack", "rest")}
          data-fill={p.fill}
          data-rail={p.rail}
          style={{ gap: space(p.gap), alignItems: p.align }}
        >
          {p.children}
        </div>
      );
    },
    Inline(p) {
      return (
        <div
          {...usePart("inline", "rest")}
          data-steady={p.steady}
          data-spread={p.spread}
          style={{
            gap: space(p.gap),
            alignItems: p.align ?? "center",
            flexWrap: p.wrap || p.spread ? "wrap" : "nowrap",
          }}
        >
          {p.children}
        </div>
      );
    },
    Grid(p) {
      return (
        <div
          {...usePart("grid", "rest")}
          style={{
            gap: space(p.gap),
            gridTemplateColumns:
              p.columns === "fit"
                ? "repeat(auto-fit,minmax(min(100%," + (p.minColumn ?? 160) + "px),1fr))"
                : "repeat(" + p.columns + ",minmax(0,1fr))",
          }}
        >
          {p.children}
        </div>
      );
    },
    Inset(p) {
      return (
        <div
          {...usePart("inset", "rest")}
          data-readable={p.readable}
          style={{ padding: space(p.space), paddingInline: space(p.inline ?? p.space) }}
        >
          {p.children}
        </div>
      );
    },
    Divider(p) {
      return (
        <div
          {...usePart("divider", "rest")}
          role="separator"
          aria-orientation={p.orientation ?? "horizontal"}
        />
      );
    },
    Press(p) {
      const { text } = useUi(),
        press = usePress(p, p.kind);
      return (
        <button
          {...usePart("press", press.state)}
          {...press.handlers}
          {...useOff(p.disabled)}
          type="button"
          aria-label={p.label && text(p.label)}
          data-kind={p.kind}
        >
          {p.children}
        </button>
      );
    },
    Button: (p) => {
      const { text } = useUi(),
        tabIndex = useTabStop(),
        press = usePress(p),
        label = text(p.label);
      return (
        <Fragment>
          <button
            {...usePart(
              "button",
              p.disabled ? "disabled" : p.busy ? "busy" : press.state,
              p.anchor,
            )}
            {...(p.expanded !== undefined && {
              "data-part": "opener",
              "data-open": p.expanded,
              "aria-haspopup": "dialog",
              "aria-expanded": p.expanded,
              // What is closed is not in the document.
              "aria-controls": p.expanded && p.anchor ? popoverId(p.anchor) : undefined,
            })}
            {...press.handlers}
            {...useOff(p.disabled, p.busy)}
            type="button"
            tabIndex={tabIndex}
            aria-busy={p.busy}
            aria-label={label}
            title={p.iconOnly ? label : undefined}
            data-size={p.size ?? "md"}
            data-variant={p.variant ?? "primary"}
            data-icon-only={p.iconOnly}
          >
            {p.busy ? "…" : glyph(p.icon, p.size)}
            {!p.iconOnly && <span className="ui-short">{label}</span>}
            {p.expanded !== undefined && <Glyph icon={BASE_ICONS["chevron-down"]} px={16} />}
          </button>
          {p.onMenu && (
            <button
              className="ui-control"
              data-part="menu"
              type="button"
              tabIndex={tabIndex}
              aria-label={label}
              aria-haspopup="menu"
              disabled={p.disabled || p.busy}
              onClick={() => p.onMenu?.()}
            >
              ⌄
            </button>
          )}
        </Fragment>
      );
    },
    Link(p) {
      const { text } = useUi(),
        press = usePress(p);
      return (
        <a
          {...usePart("link", press.state, p.anchor)}
          {...press.handlers}
          href={p.href}
          target={p.target === "external" ? "_blank" : undefined}
          rel="noopener noreferrer"
        >
          {text(p.label)}
        </a>
      );
    },
    Form(p) {
      const { text } = useUi();
      return (
        <form
          {...usePart("form", p.busy ? "busy" : "rest")}
          role="form"
          aria-label={text(p.label)}
          aria-busy={p.busy}
          onSubmit={(e) => {
            e.preventDefault();
            if (!p.busy) p.onSubmit();
          }}
        >
          {p.children}
        </form>
      );
    },
    Switch(p) {
      const { text } = useUi(),
        off = p.disabled || p.busy;
      return (
        <button
          {...usePart(
            "switch",
            p.disabled ? "disabled" : p.busy ? "busy" : p.checked ? "on" : "off",
          )}
          type="button"
          role="switch"
          aria-checked={p.checked}
          aria-busy={p.busy}
          {...useOff(off)}
          onClick={() => {
            if (!off) p.onChange?.(!p.checked);
          }}
        >
          <span className="ui-track" />
          {text(p.label)}
        </button>
      );
    },
    Checkbox(p) {
      const { text } = useUi();
      return (
        <button
          {...usePart(
            "checkbox",
            p.disabled ? "disabled" : p.checked === "mixed" ? "mixed" : p.checked ? "on" : "off",
          )}
          type="button"
          role="checkbox"
          aria-checked={p.checked}
          {...useOff(p.disabled)}
          onClick={() => {
            if (!p.disabled) p.onChange?.(p.checked !== true);
          }}
        >
          <span className="ui-box" aria-hidden>
            {p.checked === "mixed" ? "−" : p.checked ? "✓" : ""}
          </span>
          {text(p.label)}
        </button>
      );
    },
    Segmented(p) {
      return <ChoiceStrip {...p} icon={glyph} />;
    },
    Tabs(p) {
      return <ChoiceStrip {...p} icon={glyph} />;
    },
    Chip(p) {
      const { text } = useUi(),
        press = usePress({
          ...p,
          onPress() {
            if (p.onToggle) p.onToggle(!p.pressed);
            else p.onOpen?.();
          },
        });
      return (
        <>
          <button
            {...usePart(
              "chip",
              p.disabled ? "disabled" : p.pressed ? "selected" : press.state,
              p.anchor,
            )}
            {...press.handlers}
            {...useOff(p.disabled)}
            type="button"
            data-kind={p.kind}
            data-size={p.size}
            aria-pressed={p.pressed}
          >
            {p.status ? <parts.StatusMark state={p.status} /> : glyph(p.icon)}
            {text(p.label)} {p.count}
          </button>
          {p.onRemove && (
            <button
              className="ui-control"
              type="button"
              aria-label={text(p.label)}
              data-part="remove"
              disabled={p.disabled}
              onClick={() => p.onRemove?.()}
            >
              ×
            </button>
          )}
        </>
      );
    },
    List(p) {
      const { text } = useUi();
      return (
        <div {...usePart("list", "rest")} aria-label={text(p.label)} role={p.role ?? "list"}>
          {p.children}
        </div>
      );
    },
    Row(p) {
      return <Row {...p} registry={registry} icon={glyph} />;
    },
    Card(p) {
      const { text, prefs } = useUi(),
        tabIndex = useTabStop(),
        moving = !!p.busy && !prefs.reducedMotion,
        title = text(p.title);
      return (
        <article
          {...usePart(
            "card",
            p.foldable ? (p.folded ? "folded" : "open") : "rest",
            p.anchor,
            "card",
          )}
          data-variant={p.variant}
          data-busy={p.busy ? (moving ? "moving" : "still") : undefined}
          aria-label={title}
          aria-busy={p.busy}
        >
          {p.foldable ? (
            <button
              className="ui-control"
              type="button"
              tabIndex={tabIndex}
              aria-expanded={!p.folded}
              onClick={() => p.onToggle?.(!p.folded)}
            >
              <CardTitle text={title} moving={moving} />
              <Glyph icon={BASE_ICONS["chevron-down"]} px={16} />
            </button>
          ) : (
            p.title && (
              <strong className="ui-title">
                <CardTitle text={title} moving={moving} />
              </strong>
            )
          )}
          {p.subtitle && <span className="ui-muted">{text(p.subtitle)}</span>}
          {!p.folded && p.children}
        </article>
      );
    },
    KeyValue(p) {
      const { text } = useUi();
      return (
        <dl {...usePart("key-value", "rest", p.anchor)} role="group" data-size={p.size}>
          {p.items.map((x, i) => (
            <Fragment key={i}>
              <dt className="ui-muted">{text(x.key)}</dt>
              <dd className="ui-value">{text(x.value)}</dd>
            </Fragment>
          ))}
        </dl>
      );
    },
    Stat(p) {
      const { text } = useUi();
      return (
        <div {...usePart("stat", "rest", p.anchor)} role="group" aria-label={text(p.label)}>
          <span className="ui-muted">{text(p.label)}</span>
          <strong className="ui-figure">{text(p.value)}</strong>
          <span data-tone={p.deltaTone}>{text(p.delta)}</span>
        </div>
      );
    },
    Notice(p) {
      return <Notice {...p} iconNode={glyph(p.icon)} />;
    },
    LiveRegion(p) {
      const { text } = useUi();
      return (
        <div
          {...usePart("live-region", "rest")}
          data-hidden={p.hidden}
          data-short={p.short}
          data-calls={p.calls}
          role={p.live ?? "status"}
        >
          {text(p.text)}
        </div>
      );
    },
    EmptyState(p) {
      const { text } = useUi();
      return (
        <div {...usePart("empty-state", "rest")} role="status" data-kind={p.kind}>
          {glyph(p.icon)}
          {p.kind === "loading" ? <Late>{text(p.title)}</Late> : <strong>{text(p.title)}</strong>}
          {text(p.body)}
          {p.action && <parts.Button {...p.action} />}
        </div>
      );
    },
    Progress(p) {
      const { text } = useUi(),
        part = usePart("progress", p.value === undefined ? "indeterminate" : "determinate");
      if (p.shape === "ring") return <Ring {...part} label={text(p.label)} value={p.value} />;
      return <progress {...part} aria-label={text(p.label)} value={p.value} max={1} />;
    },
    Badge(p) {
      const { text, formatter } = useUi();
      return (
        <span
          {...usePart("badge", "rest")}
          role="status"
          data-tone={p.tone}
          data-size={p.size}
          aria-label={text(p.label)}
        >
          {p.count !== undefined && formatter.count(p.count)}
        </span>
      );
    },
    Tag(p) {
      const { text } = useUi();
      return (
        <span {...usePart("tag", "rest")} data-kind={p.kind} data-tone={p.tone}>
          {p.color && <span className="ui-tag-dot" style={{ background: color(p.color) }} />}
          {text(p.label)}
        </span>
      );
    },
    StatusMark: (p) => {
      const { text, theme } = useUi(),
        entry = U.stateEntry(registry, p.state),
        recipe = theme.recipes["status-mark"];
      return (
        <span
          {...usePart("status-mark", entry && entry.activity !== "none" ? "busy" : "static")}
          role="img"
          aria-label={text(entry?.word)}
          data-tone={entry?.tone}
          data-size={p.size}
        >
          {recipe.glyph === "code"
            ? entry?.code
            : recipe.glyph === "icon" && entry?.glyph
              ? glyph(entry.glyph)
              : "●"}
          {p.showWord && text(entry?.word)}
        </span>
      );
    },
    Swatch(p) {
      const { text } = useUi();
      return (
        <span
          {...usePart("swatch", "rest")}
          data-size={p.size}
          style={{ background: color(p.color) }}
          role={p.label ? "img" : undefined}
          aria-label={text(p.label)}
        />
      );
    },
    Avatar(p) {
      const { text } = useUi(),
        name = text(p.label);
      return (
        <span
          {...usePart("avatar", p.presence ?? "rest")}
          data-size={p.size}
          data-kind={p.kind}
          style={{ backgroundColor: color(p.color) }}
          role="img"
          aria-label={name}
        >
          {p.src ? (
            <img className="ui-cover" alt="" src={p.src} />
          ) : (
            (glyph(p.icon) ?? name.slice(0, 1))
          )}
        </span>
      );
    },
    Image(p) {
      const { text } = useUi(),
        [state, set] = useState("loading");
      useLayoutEffect(() => set("loading"), [p.src]);
      return (
        <img
          {...usePart("image", state)}
          src={p.src}
          alt={p.alt ? text(p.alt) : ""}
          width={p.width}
          height={p.height}
          onLoad={() => set("rest")}
          onError={() => set("error")}
        />
      );
    },
    Menu(p) {
      return <Menu {...p} />;
    },
    Peek(p) {
      return <Peek {...p} />;
    },
    Toolbar(p) {
      const { text } = useUi();
      return (
        <div
          {...usePart("toolbar", "rest", undefined, "toolbar")}
          role="toolbar"
          aria-label={text(p.label)}
        >
          {p.children}
        </div>
      );
    },
    Message(p) {
      const { text, formatter, theme } = useUi(),
        speaker = registry.speakers[p.speaker];
      return (
        <>
          <article
            {...usePart("message", p.streaming ? "streaming" : "rest", p.anchor)}
            data-align={speaker?.align}
            aria-busy={p.streaming}
          >
            <header className="ui-message-head ui-muted" data-hidden={p.nameHidden}>
              {glyph(speaker?.glyph, "sm")}
              <span>
                {text(p.title ?? speaker?.label)}{" "}
                {p.at !== undefined && formatter.time(new Date(p.at), theme.vocabulary.timeStyle)}
              </span>
            </header>
            {p.children}
          </article>
          {p.under && (
            <div className="ui-message-under ui-muted" data-align={speaker?.align}>
              {p.under}
            </div>
          )}
        </>
      );
    },
    Decision(p) {
      const { text, theme } = useUi(),
        root = useRef<HTMLDivElement>(null),
        byKey = useRef(false);
      // An answered question goes away. After the keyboard the next control takes over, as with Tab. A tap leaves the
      // focus alone, so no keyboard comes up on a phone.
      useLayoutEffect(() => {
        const el = root.current;
        return () => {
          if (!byKey.current || !el) return;
          const next = controlsAfter(el);
          queueMicrotask(() => {
            for (const at of next) if (focusLost()) at.focus({ preventScroll: true });
          });
        };
      }, []);
      const shape = U.recipeAttributes("button", theme.recipes.button);
      const option = (o: U.DecisionOption) => (
        <button
          type="button"
          className="ui-button"
          key={o.id}
          {...shape}
          data-variant={o.role}
          disabled={!!p.state && p.state !== "pending"}
          onClick={(event) => {
            byKey.current = event.detail === 0;
            p.onDecide(o.id);
          }}
        >
          {text(o.label)}
        </button>
      );
      return (
        <div
          {...usePart("decision", p.state ?? "pending", p.anchor)}
          role="group"
          aria-label={text(p.title)}
          data-variant={p.variant}
        >
          <strong className="ui-decision-title">{text(p.title)}</strong>
          {p.body}
          <div className="ui-decision-answers" ref={root}>
            {p.options.filter((o) => o.role !== "primary").map(option)}
            {p.options.filter((o) => o.role === "primary").map(option)}
          </div>
        </div>
      );
    },
    Code(p) {
      const { text } = useUi();
      return (
        <pre
          {...usePart("code", p.wrap ? "wrapped" : "rest", p.anchor)}
          role="code"
          data-kind={p.kind}
          aria-label={text(p.label)}
        >
          <code data-language={p.language}>{p.code.data}</code>
        </pre>
      );
    },
    DocumentFrame(p) {
      const { text, trustDocument } = useUi(),
        [state, set] = useState("loading");
      const url = URL.parse(p.src, document.baseURI);
      const src =
        url &&
        (url.href === "about:blank" ||
          ((url.protocol === "https:" || url.protocol === "http:") && trustDocument?.(url)))
          ? url.href
          : undefined;
      useLayoutEffect(() => set("loading"), [src]);
      const part = usePart("document-frame", src ? state : "error");
      if (!src)
        return (
          <div {...part} role="document" aria-label={text(p.title)}>
            {text(p.title)}
          </div>
        );
      return (
        <Frame
          {...part}
          title={text(p.title)}
          src={src}
          onLoad={() => {
            set("rest");
            p.onLoad?.();
          }}
          onError={() => set("error")}
        />
      );
    },
    Table(p) {
      const { text } = useUi();
      return (
        <table {...usePart("table", "rest", p.anchor)} aria-label={text(p.label)}>
          <thead>
            <tr>
              {p.columns.map((c) => (
                <th
                  key={c.id}
                  style={{ textAlign: c.align ?? "start" }}
                  aria-sort={p.sort?.column === c.id ? p.sort.direction : undefined}
                >
                  {c.sortable ? (
                    <button className="ui-control" type="button" onClick={() => p.onSort?.(c.id)}>
                      {text(c.label)}
                    </button>
                  ) : (
                    text(c.label)
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {p.rows.map((r) => (
              <tr
                key={r.id}
                tabIndex={p.onSelect ? 0 : undefined}
                onKeyDown={(e) => {
                  if (e.key === "Enter") p.onSelect?.(r.id);
                }}
                onClick={() => p.onSelect?.(r.id)}
              >
                {p.columns.map((c) => (
                  <td key={c.id} style={{ textAlign: c.align }}>
                    {text(r.cells[c.id])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      );
    },
    Key(p) {
      const { text } = useUi(),
        press = usePress(p);
      return (
        <button
          {...usePart(
            "key",
            p.disabled ? "disabled" : p.modifier && p.modifier !== "off" ? p.modifier : press.state,
          )}
          {...press.handlers}
          type="button"
          data-size={p.size}
          data-kind={p.kind}
          {...useOff(p.disabled)}
          aria-label={text(p.label)}
        >
          {glyph(p.icon) ?? text(p.label)}
        </button>
      );
    },
    Field,
    Search,
    Section,
    Composer,
    FileDrop,
    Sash,
    VirtualList,
    Drawer,
    Sheet,
    Popover,
    Page,
    Bar,
  } satisfies U.PrimitiveComponents<R, ReactNode>;
  return {
    ...parts,
    ShellFrame,
    UiProvider: (p) => (
      <Provider {...p} icon={glyph} Notice={(n) => <Notice {...n} iconNode={glyph(n.icon)} />} />
    ),
    useAnchor,
    useReducedMotion: () => useUi().prefs.reducedMotion,
    useThemeChoice: () => useUi().choice,
    useNotices: () => useUi().notices,
    useNarrow,
    useTouch: () => useUi().prefs.pointer === "coarse",
    useLayer,
    useAnchorActions: () => useUi().actions,
  };
}
