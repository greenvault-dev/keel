import { type Label, msg } from "@keel-kit/copy";
import type { FormSource, KeyboardSlot, KeyValueStorage } from "@keel-kit/device";
import type {
  Form,
  IconOf,
  PrimitiveComponents,
  ScrollMemory,
  ShellFrameProps,
  ShellPanel,
  UiRegistry,
} from "@keel-kit/ui-contracts";
import {
  Component,
  type ComponentType,
  Fragment,
  createElement as h,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  type AppManifest,
  type ChatDock,
  createChatDock,
  createLayerHost,
  DOCK_WIDTH,
  type Layer,
  type NavEntry,
  type NavGroup,
  type Navigator,
  type NavSource,
  type PageContext,
  type ProductEvents,
  type Route,
  shellCopy,
} from "./index.ts";

type Page = ComponentType<PageContext>;
export interface ShellOptions<R extends UiRegistry> {
  app: AppManifest<IconOf<R>, Page>;
  ui: PrimitiveComponents<R, ReactNode> & {
    ShellFrame: (props: ShellFrameProps<ReactNode>) => ReactNode;
  };
  navigator: Navigator;
  form: FormSource;
  slot: KeyboardSlot;
  storage: KeyValueStorage | null;
  events?: ProductEvents;
  navSources?: readonly NavSource<IconOf<R>>[];
  scroll?: ScrollMemory;
  onPageError?(error: unknown): void;
}
export interface ShellOverlay {
  kind: "drawer" | "modal";
  title: Label;
  onDismiss(this: void): void;
  children: ReactNode;
}

export interface ShellSlots extends ShellPanel {
  /** Supply controlled slots when a host already owns page routing and pane visibility. */
  page?: ReactNode;
  navigation?: ReactNode;
  header?: ReactNode;
  dockMode?: ShellFrameProps<ReactNode>["dockMode"];
  onDockDismiss?(this: void): void;
  chat?: ReactNode;
  account?: ReactNode;
  banners?: ReactNode;
}
export interface Aside {
  open(content: ReactNode): void;
  close(): void;
}
export interface Shell {
  Overlay(this: void, props: ShellOverlay): ReactNode;
  AppShell(this: void, props: ShellSlots): ReactNode;
  useNav(): Navigator & { route: Route };
  useForm(): Form;
  useKeyboardInset(): number;
  useLayer(layer: Layer | null): void;
  usePanel(placement: ShellPanel): { dockWidth: number; divider: ReactNode };
  useChatDock(): ChatDock;
  useAside(): Aside;
  SettingsPage(props: PageContext): ReactNode;
  useProviderProps(this: void): { form: Form; keyboard: KeyboardSlot; scrollMemory?: ScrollMemory };
}
/** Isolate a mounted pane and allow its host to retry it without replacing siblings. */
export class PageBoundary extends Component<
  {
    children: ReactNode;
    report?(error: unknown): void;
    fallback: ReactNode | ((retry: () => void) => ReactNode);
  },
  { failed: boolean }
> {
  override state: { failed: boolean } = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  override componentDidCatch(error: unknown): void {
    this.props.report?.(error);
  }
  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    const { fallback } = this.props;
    return typeof fallback === "function"
      ? fallback(() => this.setState({ failed: false }))
      : fallback;
  }
}
function inactive() {}
function widthOf(value: number) {
  return Number.isFinite(value) && value > 0
    ? Math.max(DOCK_WIDTH.min, Math.min(DOCK_WIDTH.max, value))
    : DOCK_WIDTH.initial;
}
const byOrder = (a: { order: number }, b: { order: number }) => a.order - b.order;
function routeKey(r: Route) {
  return JSON.stringify([r.page, r.params, r.search]);
}
export function createShell<R extends UiRegistry>(o: ShellOptions<R>): Shell {
  const { app, ui, form, navigator: nav, slot } = o,
    layers = nav.layers ?? createLayerHost(app.history);
  const sources = o.navSources ?? [];
  const pages = app.domains.flatMap((domain) =>
    domain.pages.map((page) => ({ ...page, component: domain.components[page.id] })),
  );
  const settings = app.domains.flatMap((domain) => domain.settings ?? []).toSorted(byOrder);
  const subscribe = (cb: () => void) => nav.subscribe(cb);
  const subscribeForm = (cb: () => void) => form.subscribe(cb);
  const subscribeSlot = (cb: () => void) => slot.subscribe(cb);
  function useKeyboardInset() {
    return useSyncExternalStore(
      subscribeSlot,
      () => slot.inset,
      () => 0,
    );
  }
  function useForm() {
    return useSyncExternalStore(
      subscribeForm,
      () => form.get(),
      () => form.get(),
    );
  }
  function useNav() {
    const route = useSyncExternalStore(
      subscribe,
      () => nav.current(),
      () => nav.current(),
    );
    return {
      route,
      layers,
      current: () => nav.current(),
      go: (r: Route, opts?: { replace?: boolean }) => nav.go(r, opts),
      subscribe,
      back: (fallback: string) => {
        if (!nav.layers && layers.dismiss()) return;
        nav.back(fallback);
      },
    };
  }
  function useLayer(layer: Layer | null) {
    const latest = useRef(layer);
    latest.current = layer;
    useLayoutEffect(
      () =>
        layer
          ? layers.register({
              ...layer,
              dismiss() {
                latest.current?.dismiss();
              },
            })
          : undefined,
      [layer?.id, layer?.kind, layer?.rank, layer?.sheetKind],
    );
  }
  let reveal = inactive,
    setAside: (content: ReactNode) => void = inactive;
  const dock = createChatDock(!!app.chat, () => reveal());
  const aside: Aside = { open: (content) => setAside(content), close: () => setAside(null) };
  function SettingsPage(ctx: PageContext) {
    return h(ui.Stack, {
      children: settings.map((s) =>
        h(ui.Section, { key: s.id, label: s.title, children: h(s.component, ctx) }),
      ),
    });
  }
  function usePanel(placement: ShellPanel) {
    const [width, setWidth] = useState<number>(() => widthOf(Number(o.storage?.get("dock.width"))));
    const start = useRef(width);
    function resize(next: number) {
      const value = widthOf(next);
      setWidth(value);
      o.storage?.set("dock.width", String(value));
    }

    return {
      dockWidth: width,
      divider: h(ui.Sash, {
        label: msg(shellCopy, placement.panelContent === "page" ? "resizePage" : "resize"),
        value: { now: width, min: DOCK_WIDTH.min, max: DOCK_WIDTH.max },
        onDragStart() {
          start.current = width;
        },
        onDrag(delta) {
          resize(start.current + (placement.panelSide === "left" ? delta : -delta));
        },
        onDragEnd() {},
        onReset() {
          resize(DOCK_WIDTH.initial);
        },
      }),
    };
  }
  function Overlay({ kind, title, onDismiss, children }: ShellOverlay) {
    const id = useId();
    useLayer({ id, kind: kind === "drawer" ? "drawer" : "sheet", dismiss: onDismiss });
    return kind === "drawer"
      ? h(ui.Drawer, {
          label: title,
          trailing: h(ui.Button, {
            label: msg(shellCopy, "close"),
            variant: "quiet",
            onPress: onDismiss,
          }),
          open: true,
          onDismiss,
          children,
        })
      : h(ui.Sheet, { kind, title, open: true, initialFocus: "first", onDismiss, children });
  }
  function AppShell({
    chat,
    account,
    banners,
    page: customPage,
    navigation,
    header: customHeader,
    dockMode,
    onDockDismiss,
    ...placement
  }: ShellSlots) {
    const current = useNav(),
      { route } = current,
      formNow = useForm(),
      phone = formNow === "phone";
    const inset = useKeyboardInset();
    const [drawer, showDrawer] = useState(false),
      [panel, showPanel] = useState<ReactNode>(null);
    const [open, showDock] = useState(false);
    const { dockWidth, divider } = usePanel(placement);
    const [, invalidate] = useState(0);
    useEffect(() => {
      const stops = sources.map((s) => s.subscribe(() => invalidate((n) => n + 1)));
      return () => {
        for (const stop of stops) stop();
      };
    }, []);
    const home = app.chat?.placement[formNow] === "home";
    useLayoutEffect(() => {
      if (home && route.page === app.home) showDock(true);
    }, [home, route.page]);
    const dismissDock = onDockDismiss ?? (() => showDock(false));
    const mode =
      dockMode ??
      (!chat || !app.chat
        ? "hidden"
        : home && route.page === app.home
          ? "home"
          : home || !open
            ? "hidden"
            : phone
              ? "sheet"
              : "panel");
    useLayoutEffect(() => {
      setAside = showPanel;
      reveal = () => {
        showDrawer(false);
        if (home && nav.current().page !== app.home)
          nav.go({ page: app.home, params: {}, search: {} });
        else showDock(true);
      };
      return () => {
        setAside = inactive;
        reveal = inactive;
      };
    }, [home]);
    useEffect(() => {
      if (!phone) showDrawer(false);
    }, [phone]);
    useLayer(
      !phone && panel ? { id: "aside", kind: "aside", dismiss: () => showPanel(null) } : null,
    );
    useLayer(
      mode === "sheet" || mode === "panel"
        ? { id: "dock", kind: mode === "sheet" ? "sheet" : "dock", dismiss: dismissDock }
        : null,
    );
    const context: PageContext = {
      params: route.params,
      search: route.search,
      ...(o.events ? { events: o.events } : {}),
      open: (page, params = {}, search = {}) => current.go({ page, params, search }),
      back: (fallback) => current.back(fallback),
    };
    const page = pages.find((p) => p.id === route.page);
    const body = page?.component ?? app.dynamic?.find((d) => d.id === route.page)?.component;
    const title =
      mode === "home" && app.chat ? app.chat.title : (page?.title ?? { data: route.page });
    const groups = new Map<string, { group: NavGroup; entries: NavEntry<IconOf<R>>[] }>();
    function append(group: NavGroup, entries: readonly NavEntry<IconOf<R>>[]) {
      const bucket = groups.get(group.id) ?? { group, entries: [] };
      bucket.entries.push(...entries);
      groups.set(group.id, bucket);
    }
    for (const domain of app.domains)
      append(
        domain.group,
        domain.pages
          .filter((p) => p.nav && (!p.forms || p.forms.includes(formNow)))
          .map((p) => ({ ...p, route: { page: p.id, params: {}, search: {} } })),
      );
    for (const source of sources) append(source.group, source.entries());
    const links = h(ui.Stack, {
      children: [
        ...[...groups.values()]
          .toSorted((a, b) => byOrder(a.group, b.group))
          .filter((g) => g.entries.length)
          .map(({ group, entries }) =>
            h(ui.Section, {
              key: group.id,
              label: group.title,
              children: entries.toSorted(byOrder).map((e) =>
                h(ui.Button, {
                  key: e.id,
                  label: e.title,
                  ...(e.icon ? { icon: e.icon } : {}),
                  variant: routeKey(e.route) === routeKey(route) ? "tinted" : "quiet",
                  onPress() {
                    showDrawer(false);
                    nav.go(e.route);
                  },
                }),
              ),
            }),
          ),
        account,
      ],
    });
    const button = (label: Label, onPress: () => void) =>
      h(ui.Button, { variant: "quiet", label, onPress });
    const chatTitle = app.chat?.title ?? msg(shellCopy, "chat");
    const header = h(
      Fragment,
      null,
      h(ui.Bar, {
        edge: "top",
        title,
        leading: phone ? button(msg(shellCopy, "menu"), () => showDrawer(true)) : undefined,
        trailing:
          app.chat && chat && mode !== "home"
            ? button(open && !home ? msg(shellCopy, "close") : chatTitle, () =>
                open && !home ? showDock(false) : reveal(),
              )
            : undefined,
      }),
      banners,
    );
    const content = h(PageBoundary, {
      key: routeKey(route),
      report: (error) => o.onPageError?.(error),
      fallback: h(ui.Text, { text: msg(shellCopy, "error") }),
      children: h(ui.Page, {
        title,
        restoreKey: routeKey(route),
        children: body ? h(body, context) : h(ui.Text, { text: msg(shellCopy, "unknown") }),
      }),
    });
    const dockContent = h(Fragment, null, mode === "panel" ? divider : null, chat);
    return h(
      Fragment,
      null,
      h(ui.ShellFrame, {
        ...placement,
        form: formNow,
        header: customHeader === undefined ? header : customHeader,
        nav: phone ? null : navigation === undefined ? links : navigation,
        aside: phone ? null : panel,
        children: customPage === undefined ? content : customPage,
        dock: dockContent,
        dockMode: mode,
        dockTitle: chatTitle,
        dockWidth,
        keyboardInset: inset,
        onDismiss: dismissDock,
      }),
      phone &&
        drawer &&
        h(Overlay, {
          kind: "drawer",
          title: msg(shellCopy, "navigation"),
          onDismiss: () => showDrawer(false),
          children: navigation === undefined ? links : navigation,
        }),
      phone &&
        !!panel &&
        h(Overlay, {
          kind: "modal",
          title: msg(shellCopy, "navigation"),
          onDismiss: () => showPanel(null),
          children: panel,
        }),
    );
  }
  return {
    AppShell,
    Overlay,
    useForm,
    useKeyboardInset,
    usePanel,
    useNav,
    useLayer,
    useChatDock: () => dock,
    useAside: () => aside,
    SettingsPage,
    useProviderProps() {
      return { form: useForm(), keyboard: slot, ...(o.scroll ? { scrollMemory: o.scroll } : {}) };
    },
  };
}
