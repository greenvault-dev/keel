import { type Cancel, type Clock, jsonEqual, systemClock } from "@keel-kit/base";
import type { Formatter, Label } from "@keel-kit/copy";
import { useCopy, useFormatter, useLabel } from "@keel-kit/copy/react";
import { createKeyboardSlot, type KeyboardSlot } from "@keel-kit/device";
import { displayMode } from "@keel-kit/device/web";
import type { FrameScheduler, Haptics, SpringParams } from "@keel-kit/motion";
import { resolveTheme, type Theme, type ThemeSet } from "@keel-kit/theme";
import { projectDocument, projectWeb, rootAttributes } from "@keel-kit/theme/web";
import { DURATION_SCALES, type MaterialSurface } from "@keel-kit/tokens";
import * as U from "@keel-kit/ui-contracts";
import {
  createContext,
  type JSX,
  type ReactNode,
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import {
  FOCUSABLE,
  focusLost,
  keepFocus,
  openedFrom,
  type Place,
  placeOf,
  returnFocus,
} from "./focus.ts";
import { DocumentStyle } from "./frame.ts";

export interface UiProviderProps {
  themes: ThemeSet<string>;
  preferences: U.PreferenceStore;
  form: U.Form;
  viewport?: U.ViewportSource;
  /** Fit a full-screen application to the visible frame. Children own their scrolling. */
  viewportFrame?: boolean;
  /** Keep theme attributes and variables on this subtree for embedded previews. */
  scoped?: boolean;
  /** A contained specimen can slow motion and request stricter accessibility settings. */
  preview?: { slow?: boolean; still?: boolean; opaque?: boolean };
  prefs?: U.PreferenceSource;
  haptics?: Haptics;
  scheduler?: FrameScheduler;
  materials?: U.MaterialHost;
  formatter?: Formatter;
  clock?: Clock;
  fonts?: U.FontSource;
  keyboard?: KeyboardSlot;
  scrollMemory?: U.ScrollMemory;
  /**
   * The app's stack of open layers. Sheets, drawers, menus and popovers register with it, so Back closes the
   * top one. app-shell supplies it. A scoped provider ignores it.
   */
  layers?: U.LayerHost;
  /** Only approve documents served with a restrictive resource policy. */
  trustDocument?: (url: URL) => boolean;
  /** Reorders, removes, adds or renames the commands of every menu that names its surface. */
  menuPolicy?: U.MenuPolicy;
  children: ReactNode;
}
export type NoticeInput = Omit<U.NoticeProps<U.UiRegistry>, "placement">;
export interface Choice {
  choice: U.ThemeChoice;
  set(c: Partial<U.ThemeChoice>): void;
}
export interface Notices {
  /** Call what it returns when the notice is not true any more. It leaves at once, if it still shows. */
  show(n: NoticeInput): () => void;
}
interface Runtime {
  portal: HTMLDivElement | null;
  paced: (params: SpringParams) => SpringParams;
  preview: boolean;
  theme: Theme;
  choice: Choice;
  notices: Notices;
  anchors: Map<string, HTMLElement>;
  actions: U.Highlighter;
  form: U.Form;
  prefs: U.Preferences;
  clock: Clock;
  scheduler: FrameScheduler;
  formatter: Formatter;
  text: (l?: Label) => string;
  trustDocument: UiProviderProps["trustDocument"];
  menuPolicy: U.MenuPolicy | undefined;
  icon(this: void, id?: string, size?: string): ReactNode;
  scroll: U.ScrollMemory;
  haptics: Haptics;
  keyboard: KeyboardSlot;
  viewport: U.Viewport;
  materials: U.MaterialHost;
  back: U.LayerHost | undefined;
  /** What to return focus to: the focused element, or the button just pressed where the browser focuses none. */
  opener(this: void): Element | null;
  layers: U.SheetLayerState;
  layer: (e: U.SheetLayerEvent) => void;
  dismiss: Map<string, () => void>;
  rows: Map<string, () => void>;
  row: (e: U.OpenRowEvent) => void;
}
const Context = createContext<Runtime | null>(null);
export function useUi(): Runtime {
  const u = useContext(Context);
  if (!u) throw new Error("Mount UiProvider around the primitives");
  return u;
}
/** Lets the app's Back close something open over the page. Null while it is closed. */
export function useLayer(layer: Omit<U.Layer, "id"> | null): void {
  const { back } = useUi(),
    id = useId(),
    latest = useRef(layer);
  latest.current = layer;
  const { kind, rank, sheetKind } = layer ?? {};
  useLayoutEffect(
    () =>
      back && kind
        ? back.register({
            id,
            kind,
            // Read when Back is pressed. Registering again would lift the layer over those opened since.
            get dismissible() {
              return latest.current?.dismissible !== false;
            },
            ...(rank !== undefined && { rank }),
            ...(sheetKind && { sheetKind }),
            dismiss: () => latest.current?.dismiss(),
          })
        : undefined,
    [back, id, kind, rank, sheetKind],
  );
}
/** What the layer that closes right now was opened from. One that takes its place was opened from there as well. */
let closing: readonly Place[] = [];
/** Remembers what had focus when a layer opened and gives focus back when it closes. */
export function useFocusReturn(
  open: boolean,
  layer: Element | null | undefined,
  source?: U.AnchorRef,
): void {
  const { anchors, opener } = useUi(),
    from = useRef(source),
    places = useRef<readonly Place[]>([]);
  from.current = source;
  useLayoutEffect(() => {
    if (!open) return undefined;
    const anchor = () => from.current && anchors.get(from.current.id);
    const found = [anchor(), opener()].map(placeOf).filter((at) => at !== undefined),
      before = found.length > 0 ? found : closing;
    places.current = before;
    return () => {
      closing = before;
      queueMicrotask(() => {
        closing = [];
        // Looked up again: closing may bring back the page that holds the anchor.
        const back = placeOf(anchor());
        returnFocus(back ? [back, ...before] : before);
      });
    };
  }, [open, anchors, opener]);
  useLayoutEffect(() => {
    if (open && layer) openedFrom(layer, places.current);
  }, [open, layer]);
}
export function useAnchor(): [(el: HTMLElement | null) => void, U.AnchorRef] {
  const { anchors } = useUi(),
    id = useId();
  return [
    useCallback(
      (el) => {
        if (el) anchors.set(id, el);
        else anchors.delete(id);
      },
      [id, anchors],
    ),
    useMemo(() => U.anchorRef(id), [id]),
  ];
}
export function browserPrefs(
  query: (q: string) => MediaQueryList = (q) => matchMedia(q),
): U.PreferenceSource {
  const [dark, motion, transparency, contrast, coarse] = [
    "prefers-color-scheme: dark",
    "prefers-reduced-motion: reduce",
    "prefers-reduced-transparency: reduce",
    "prefers-contrast: more",
    "pointer: coarse",
  ].map((q) => query("(" + q + ")"));
  const get = (): U.Preferences => ({
    scheme: dark?.matches ? "dark" : "light",
    pointer: coarse?.matches ? "coarse" : "fine",
    reducedMotion: !!motion?.matches,
    reducedTransparency: !!transparency?.matches,
    increasedContrast: !!contrast?.matches,
  });
  return {
    get,
    subscribe(cb) {
      const emit = () => cb(get()),
        all = [dark, motion, transparency, contrast, coarse];
      for (const m of all) m?.addEventListener("change", emit);
      return () => {
        for (const m of all) m?.removeEventListener("change", emit);
      };
    },
  };
}
/** Distance from a layout-fixed bottom edge to the visible frame. */
export function fixedBottom(viewport: U.Viewport, lift: number): number {
  return Math.max(0, lift - (viewport.offsetTop ?? 0));
}
export const viewportSource: U.ViewportSource = {
  subscribe(cb) {
    const v = window.visualViewport,
      probe = document.createElement("div");
    probe.style.cssText =
      "position:fixed;visibility:hidden;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);border-radius:var(--ui-device-corner,0px)";
    document.body.append(probe);
    const standalone = displayMode().standalone;
    let revealTop = 0,
      baseline = 0,
      width = innerWidth,
      last: U.Viewport | undefined;
    const measure = () => {
      if (width !== innerWidth) {
        width = innerWidth;
        revealTop = 0;
        baseline = 0;
      }
      const editing =
        document.activeElement?.matches(
          "input:not([readonly]),textarea:not([readonly]),[contenteditable=true]",
        ) === true;
      // In an installed app innerHeight can change during keyboard animation.
      // Keep the largest unfocused height at this width across focus handoffs.
      const unscaled = !v || v.scale === 1;
      if (!standalone || !v) baseline = innerHeight;
      else if (!editing && unscaled) baseline = Math.max(baseline, v.height);
      const height = v?.height ?? innerHeight,
        css = getComputedStyle(probe);
      // A reveal pan can consume the whole occluded height. It moves the visible
      // origin without changing the amount of space taken by the keyboard.
      const keyboard = editing && unscaled ? Math.max(0, (baseline || innerHeight) - height) : 0;
      // A blur between pointerdown and click can precede the viewport's return.
      // Keep tracking the actual reveal pan until it settles so the tapped control stays put.
      const trackingPan = editing || (revealTop > 0 && height < baseline);
      revealTop = trackingPan && unscaled ? Math.max(0, v?.offsetTop ?? 0) : 0;
      const next: U.Viewport = {
        height,
        keyboard,
        offsetTop: revealTop,
        corner: parseFloat(css.borderTopLeftRadius) || 0,
        safe: {
          top: parseFloat(css.paddingTop),
          right: parseFloat(css.paddingRight),
          bottom: parseFloat(css.paddingBottom),
          left: parseFloat(css.paddingLeft),
        },
      };
      // Every focus change measures. Laying out anew for the same viewport can move a control under a press.
      if (jsonEqual(last, next)) return;
      last = next;
      cb(next);
    };
    measure();
    window.addEventListener("resize", measure);
    document.addEventListener("focusin", measure);
    document.addEventListener("focusout", measure);
    v?.addEventListener("resize", measure);
    v?.addEventListener("scroll", measure);
    return () => {
      probe.remove();
      window.removeEventListener("resize", measure);
      document.removeEventListener("focusin", measure);
      document.removeEventListener("focusout", measure);
      v?.removeEventListener("resize", measure);
      v?.removeEventListener("scroll", measure);
    };
  },
};
export const frames: FrameScheduler = {
  now: () => performance.now(),
  request(cb) {
    const id = requestAnimationFrame(cb);
    return () => cancelAnimationFrame(id);
  },
};
const vibration: Haptics = {
  play(kind) {
    navigator.vibrate?.(kind === "commit" ? 20 : 10);
  },
};
export function usePart<P extends U.PrimitiveId>(
  id: P,
  state: string,
  anchor?: U.AnchorRef,
  material?: MaterialSurface,
): { ref: (n: HTMLElement | null) => void; className: string; "data-ui": P; "data-state": string } {
  const u = useUi(),
    key = useId(),
    [node, setNode] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!node) return undefined;
    if (anchor) u.anchors.set(anchor.id, node);
    const cancel =
      material &&
      u.materials.register(
        {
          id: key,
          apply: (m) => {
            node.dataset.material = m;
          },
        },
        u.theme.material.surfaces[material],
        id === "sheet" ? 2 : 1,
      );
    return () => {
      cancel?.();
      if (anchor && u.anchors.get(anchor.id) === node) u.anchors.delete(anchor.id);
    };
  }, [anchor, key, node, u.anchors, material, u.materials, u.theme, id]);
  return {
    ref: setNode,
    className: "ui-" + id,
    "data-ui": id,
    "data-state": state,
    ...U.recipeAttributes(id, u.theme.recipes[id]),
  };
}
export function highlighter(anchors: Map<string, HTMLElement>, clock: Clock): U.Highlighter {
  const timers = new WeakMap<HTMLElement, Cancel>();
  return {
    highlight(a, ms) {
      const el = anchors.get(a.id);
      if (!el?.isConnected) return;
      timers.get(el)?.();
      const previous = el.dataset.before ?? el.dataset.state ?? "rest";
      el.dataset.before = previous;
      el.dataset.state = "highlight";
      timers.set(
        el,
        clock.setTimeout(() => {
          if (el.dataset.state === "highlight") el.dataset.state = previous;
          delete el.dataset.before;
          timers.delete(el);
        }, ms),
      );
    },
    scrollTo(a) {
      anchors.get(a.id)?.scrollIntoView({ block: "nearest" });
    },
  };
}
export const browserFonts: U.FontSource = {
  async load(faces) {
    await Promise.allSettled(
      faces.map(async (f) => document.fonts.load("1em " + JSON.stringify(f.family))),
    );
  },
  links: () => [],
};
export function browserMaterials(source: U.PreferenceSource): U.MaterialHost {
  return {
    register(handle, requested) {
      const apply = (p: U.Preferences) =>
        handle.apply(p.reducedTransparency || p.increasedContrast ? "solid" : requested);
      apply(source.get());
      return source.subscribe(apply);
    },
  };
}
export function Provider(
  p: UiProviderProps & {
    icon(this: void, id?: string, size?: string): ReactNode;
    Notice: (p: U.NoticeProps<U.UiRegistry>) => ReactNode;
  },
): JSX.Element {
  const { themes, preferences, form, clock = systemClock, viewport = viewportSource } = p;
  const initial = themes.themes[0];
  if (!initial) throw new Error("UiProvider requires a theme");
  const source = useMemo(() => {
    const base = p.prefs ?? browserPrefs();
    if (!p.preview) return base;
    const project = (v: U.Preferences) => ({
      ...v,
      reducedMotion: v.reducedMotion || !!p.preview?.still,
      reducedTransparency: v.reducedTransparency || !!p.preview?.opaque,
    });
    return {
      get: () => project(base.get()),
      subscribe: (cb: (v: U.Preferences) => void) => base.subscribe((v) => cb(project(v))),
    };
  }, [p.prefs, p.preview]);
  const [prefs, update] = useState(() => source.get());
  useLayoutEffect(() => {
    update(source.get());
    return source.subscribe(update);
  }, [source]);
  const [choice, choose] = useState<U.ThemeChoice>({
    theme: initial.id,
    mode: initial.defaultMode,
  });
  const version = useRef(0);
  useLayoutEffect(() => {
    let active = true;
    const v = version.current;
    void preferences.load().then((c) => {
      if (c && active && v === version.current && themes.get(c.theme)) choose(c);
    });
    return () => {
      active = false;
    };
  }, [preferences, themes]);
  const theme = themes.get(choice.theme) ?? initial,
    mode = choice.mode === "system" ? prefs.scheme : choice.mode;
  const instance = useId();
  const local = useRef<HTMLDivElement>(null);
  const css = useMemo(
    () => projectWeb(theme, p.scoped ? { scope: { instance } } : undefined).css,
    [theme, p.scoped, instance],
  );
  const [vp, measure] = useState<U.Viewport>({
    height: innerHeight,
    safe: { top: 0, right: 0, bottom: 0, left: 0 },
    corner: 0,
    keyboard: 0,
  });
  const preview = !!(p.scoped && p.preview);
  useLayoutEffect(() => (preview ? undefined : keepFocus()), [preview]);
  useLayoutEffect(() => {
    const root = local.current;
    const frame = root?.parentElement;
    if (!root) return undefined;
    if (!preview || !frame) {
      const style = (p.scoped ? root : document.documentElement).style;
      const height = style.getPropertyValue("--ui-height");
      const top = style.getPropertyValue("--ui-viewport-top");
      const cancel = viewport.subscribe((next) => {
        // A reveal can resize and pan before the next React commit. Move both
        // edges in the same notification, including during a tap through blur.
        style.setProperty("--ui-height", next.height + "px");
        style.setProperty("--ui-viewport-top", (next.offsetTop ?? 0) + "px");
        measure(next);
      });
      return () => {
        cancel();
        style.setProperty("--ui-height", height);
        style.setProperty("--ui-viewport-top", top);
      };
    }
    const sync = () => {
      // A caption above the specimen can scroll out of the visible frame.
      const offset =
        root.getBoundingClientRect().top - frame.getBoundingClientRect().top - frame.clientTop;
      const height = frame.clientHeight - Math.max(0, Math.round(offset));
      if (height > 0)
        measure((old) =>
          old.height === height
            ? old
            : {
                height,
                keyboard: 0,
                corner: 0,
                safe: { top: 0, right: 0, bottom: 0, left: 0 },
              },
        );
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(frame);
    observer.observe(root);
    frame.addEventListener("scroll", sync);
    return () => {
      observer.disconnect();
      frame.removeEventListener("scroll", sync);
    };
  }, [viewport, preview, p.scoped]);
  const keyboard = useMemo(
    () => p.keyboard ?? createKeyboardSlot(viewport, { defaultHeight: 0 }),
    [p.keyboard, viewport],
  );
  const inset = useSyncExternalStore(
    useCallback((cb) => keyboard.subscribe(cb), [keyboard]),
    () => keyboard.inset,
  );
  const originals = useRef(new Map<string, Cancel>());
  useLayoutEffect(() => {
    const root = p.scoped ? local.current : document.documentElement;
    if (!root) return;
    const attrs = rootAttributes({ theme: theme.id, mode, form, pointer: prefs.pointer });
    const lift = !preview && keyboard.owner ? inset : vp.keyboard;
    const values: Record<string, number> = {
      keyboard: lift,
      "viewport-bottom": fixedBottom(vp, lift),
      corner: vp.corner,
      hit: U.HIT_MIN[prefs.pointer],
    };
    if (preview) {
      values.height = vp.height;
      values["viewport-top"] = 0;
    }
    for (const [edge, value] of Object.entries(vp.safe)) values["safe-" + edge] = value;
    const { current: undo } = originals;
    for (const [k, v] of Object.entries(attrs)) {
      const old = root.getAttribute(k);
      root.setAttribute(k, v);
      if (!undo.has(k))
        undo.set(k, () => (old === null ? root.removeAttribute(k) : root.setAttribute(k, old)));
    }
    for (const [k, v] of Object.entries(values)) {
      const key = "--ui-" + k,
        old = root.style.getPropertyValue(key);
      root.style.setProperty(key, v + "px");
      if (!undo.has(key)) undo.set(key, () => root.style.setProperty(key, old));
    }
  }, [theme, mode, form, prefs, vp, inset, keyboard, p.scoped, preview]);
  // Taking a value away between two updates lays the page out without it, and an open sheet loses its scroll position.
  useLayoutEffect(() => {
    const { current: undo } = originals;
    return () => {
      for (const restore of undo.values()) restore();
      undo.clear();
    };
  }, [p.scoped, preview]);
  useLayoutEffect(() => {
    const faces = Object.values(resolveTheme(theme, mode, form).tokens.font);
    void (p.fonts ?? browserFonts).load(faces);
  }, [theme, mode, form, p.fonts]);
  const materials = useMemo(() => p.materials ?? browserMaterials(source), [p.materials, source]);
  const labels = useLabel(),
    formatter = useFormatter();
  // A CopyProvider without the renderer's words fails here, not when the first menu or sheet opens.
  useCopy(U.uiCopy);
  const [anchors] = useState(() => new Map<string, HTMLElement>()),
    [scroll] = useState(() => U.memoryScrollMemory());
  const actions = useMemo(() => highlighter(anchors, clock), [anchors, clock]);
  const [toast, show] = useState<NoticeInput>(),
    toastKey = useRef(0);
  const [dismiss] = useState(() => new Map<string, () => void>()),
    [rows] = useState(() => new Map<string, () => void>());
  const layers = useRef(U.SHEET_LAYERS_EMPTY),
    [stack, setStack] = useState(layers.current),
    slot = useRef(U.OPEN_ROW_NONE);
  const layer = useCallback(
    (e: U.SheetLayerEvent) => {
      const step = U.sheetLayerReducer(layers.current, e);
      layers.current = step.state;
      setStack(step.state);
      for (const effect of step.effects) {
        if (effect.type === "dismiss") dismiss.get(effect.id)?.();
        // The closing layer knows more places than its source and returns focus itself.
        else if (effect.type === "focus-layer")
          queueMicrotask(() => {
            if (focusLost()) document.getElementById(effect.id)?.focus();
          });
      }
    },
    [dismiss],
  );
  const pressed = useRef<Element | null>(null);
  const opener = useCallback(() => {
    const { activeElement: at, body } = document,
      press = pressed.current;
    return press?.isConnected && (!at || at === body || at.contains(press)) ? press : at;
  }, []);
  const row = useCallback(
    (e: U.OpenRowEvent) => {
      const step = U.openRowReducer(slot.current, e);
      slot.current = step.state;
      for (const f of step.effects) rows.get(f.id)?.();
    },
    [rows],
  );
  useLayoutEffect(() => {
    const away = (e: Event) => {
      if (
        e.type === "scroll" ||
        !(e.target instanceof Element) ||
        e.target.closest(".ui-row")?.id !== slot.current.open?.id
      )
        row({ type: "away" });
    };
    const press = (e: Event) => {
      pressed.current =
        e.type === "pointerdown" && e.target instanceof Element
          ? e.target.closest(FOCUSABLE)
          : null;
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !layers.current.layers.length) return;
      const scope = e.target instanceof Element ? e.target.closest(".ui-scoped") : null;
      if (scope !== (p.scoped ? local.current : null)) return;
      if (!(e.target instanceof Element && e.target.closest(".ui-popover, .ui-menu"))) {
        e.preventDefault();
        e.stopPropagation();
        layer({ type: "escape" });
      }
    };
    document.addEventListener("pointerdown", press, true);
    document.addEventListener("keydown", press, true);
    document.addEventListener("keydown", escape, true);
    document.addEventListener("pointerdown", away, true);
    document.addEventListener("scroll", away, true);
    return () => {
      document.removeEventListener("pointerdown", press, true);
      document.removeEventListener("keydown", press, true);
      document.removeEventListener("keydown", escape, true);
      document.removeEventListener("pointerdown", away, true);
      document.removeEventListener("scroll", away, true);
    };
  }, [layer, row, p.scoped]);
  const [portal, mount] = useState<HTMLDivElement | null>(null);
  const pace = DURATION_SCALES[theme.tokens.duration];
  const slow = p.preview?.slow ? 2 : 1;
  const runtime: Runtime = {
    portal,
    paced: ([response, damping]) => [
      response * (pace.base / DURATION_SCALES.standard.base) * slow,
      theme.tokens.duration === "calm" ? 1 : damping,
    ],
    preview,
    theme,
    form,
    clock,
    prefs,
    keyboard,
    viewport: vp,
    materials,
    anchors,
    actions,
    back: p.scoped ? undefined : p.layers,
    opener,
    layer,
    layers: stack,
    dismiss,
    rows,
    row,
    formatter: p.formatter ?? formatter,
    text: (l) => (l ? labels.text(l) : ""),
    trustDocument: p.trustDocument,
    menuPolicy: p.menuPolicy,
    icon: p.icon,
    scroll: p.scrollMemory ?? scroll,
    haptics: p.haptics ?? vibration,
    scheduler: p.scheduler ?? frames,
    choice: {
      choice,
      set(partial) {
        const next = { ...choice, ...partial };
        if (!themes.get(next.theme)) return;
        version.current++;
        void preferences.save(next);
        if (!p.scoped && !prefs.reducedMotion && document.startViewTransition)
          document.startViewTransition(() => flushSync(() => choose(next)));
        else choose(next);
      },
    },
    notices: {
      show(n) {
        toast?.onDismiss?.("evicted");
        toastKey.current++;
        show(n);
        return () => show((now) => (now === n ? undefined : now));
      },
    },
  };
  /** Pressing one of its buttons is the answer to a toast. */
  const answered = (action: U.ActionProps) => ({
    ...action,
    onPress() {
      show(undefined);
      action.onPress();
    },
  });
  const notice = toast && (
    <p.Notice
      key={toastKey.current}
      {...toast}
      placement="toast"
      {...(toast.action && { action: answered(toast.action) })}
      {...(toast.other && { other: answered(toast.other) })}
      onDismiss={(reason) => {
        toast.onDismiss?.(reason);
        show(undefined);
      }}
    />
  );
  const documentStyle = useMemo(() => projectDocument(theme, mode, form), [theme, mode, form]);
  return (
    <Context value={runtime}>
      <DocumentStyle value={documentStyle}>
        <style>{css}</style>
        <div
          className={p.scoped ? "ui-root ui-scoped" : "ui-root"}
          ref={local}
          data-ui-instance={p.scoped ? instance : undefined}
          data-viewport-frame={p.viewportFrame}
          inert={!p.scoped && stack.layers.length > 0}
        >
          {p.scoped ? (
            <>
              {preview && (
                <div className="ui-preview-pin">
                  <div className="ui-preview-layers" ref={mount}>
                    {notice}
                  </div>
                </div>
              )}
              <div className="ui-contents" inert={stack.layers.length > 0}>
                {p.children}
              </div>
              {!preview && (
                <div className="ui-contents" ref={mount}>
                  {notice}
                </div>
              )}
            </>
          ) : (
            p.children
          )}
        </div>
        {!p.scoped && notice}
      </DocumentStyle>
    </Context>
  );
}
