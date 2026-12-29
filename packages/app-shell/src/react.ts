import { type Label, msg } from "@keel-kit/copy";
import type { FormSource, KeyboardSlot, KeyValueStorage } from "@keel-kit/device";
import {
  type Form,
  type IconOf,
  type LayerHost,
  PANE_WIDTHS,
  type PaneRange,
  type PrimitiveComponents,
  type ScrollMemory,
  type ShellFrameProps,
  type ShellPanel,
  type UiRegistry,
} from "@keel-kit/ui-contracts";
import {
  Component,
  type ComponentType,
  Fragment,
  createElement as h,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from "react";
import {
  type AppManifest,
  type ChatDock,
  createChatDock,
  createLayerHost,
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
type Pane = NonNullable<ShellPanel["panelContent"]>;
export interface ShellPanes extends ShellPanel {
  /** The widths of each content while it is the secondary pane. PANE_WIDTHS for one that is absent. */
  paneWidths?: Partial<Record<Pane, PaneRange>>;
  /** What the divider is called, such as "Resize report and chat". "Resize panes" without it. */
  dividerLabel?: Label;
}

export interface ShellSlots extends ShellPanes {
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
  AppShell(this: void, props: ShellSlots): ReactNode;
  useNav(): Navigator & { route: Route };
  useForm(): Form;
  usePanel(
    panes: ShellPanes,
  ): Required<Pick<ShellFrameProps<ReactNode>, "dockWidth" | "mainMin" | "divider">>;
  useChatDock(): ChatDock;
  useAside(): Aside;
  SettingsPage(props: PageContext): ReactNode;
  /** Spread on UiProvider. Its layers let Back close what the renderer opens over the page. */
  useProviderProps(this: void): {
    form: Form;
    keyboard: KeyboardSlot;
    layers: LayerHost;
    scrollMemory?: ScrollMemory;
  };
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
  const saved = (pane: Pane) => Number(o.storage?.get(pane + ".width"));
  function usePanel({ panelContent = "dock", paneWidths, dividerLabel }: ShellPanes) {
    const [widths, setWidths] = useState(() => ({ dock: saved("dock"), page: saved("page") }));
    const widthOf = (pane: Pane) => paneWidths?.[pane] ?? PANE_WIDTHS[pane];
    const range = widthOf(panelContent),
      main = widthOf(panelContent === "page" ? "dock" : "page");
    const width = widths[panelContent];
    function resize(value: number) {
      setWidths({ ...widths, [panelContent]: value });
      o.storage?.set(panelContent + ".width", String(value));
    }
    return {
      dockWidth: width > 0 ? Math.max(range.min, Math.min(range.max, width)) : range.initial,
      mainMin: main.min,
      divider: {
        label: dividerLabel ?? msg(shellCopy, "resize"),
        min: range.min,
        max: range.max,
        onResize: resize,
        onReset: () => resize(range.initial),
      },
    };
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
    paneWidths,
    dividerLabel,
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
    const widths = usePanel({
      ...placement,
      ...(paneWidths && { paneWidths }),
      ...(dividerLabel && { dividerLabel }),
    });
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
      rail: true,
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
      fallback: (retry) =>
        h(ui.Page, {
          title,
          children: h(ui.EmptyState, {
            kind: "error",
            icon: "warning",
            title: msg(shellCopy, "error"),
            action: { label: msg(shellCopy, "retry"), onPress: retry },
          }),
        }),
      children: h(ui.Page, {
        title,
        restoreKey: routeKey(route),
        children: body
          ? h(body, context)
          : h(ui.EmptyState, { kind: "error", title: msg(shellCopy, "unknown") }),
      }),
    });
    return h(
      Fragment,
      null,
      h(ui.ShellFrame, {
        ...placement,
        ...widths,
        form: formNow,
        header: customHeader === undefined ? header : customHeader,
        nav: phone ? null : navigation === undefined ? links : navigation,
        aside: phone ? null : panel,
        children: customPage === undefined ? content : customPage,
        dock: chat,
        dockMode: mode,
        dockTitle: chatTitle,
        keyboardInset: inset,
        onDismiss: dismissDock,
      }),
      phone &&
        drawer &&
        h(ui.Drawer, {
          open: true,
          label: msg(shellCopy, "navigation"),
          onDismiss: () => showDrawer(false),
          children: navigation === undefined ? links : navigation,
        }),
      phone &&
        !!panel &&
        h(ui.Sheet, {
          open: true,
          kind: "modal",
          initialFocus: "first",
          title: msg(shellCopy, "navigation"),
          onDismiss: () => showPanel(null),
          children: panel,
        }),
    );
  }
  return {
    AppShell,
    useForm,
    usePanel,
    useNav,
    useChatDock: () => dock,
    useAside: () => aside,
    SettingsPage,
    useProviderProps() {
      return {
        form: useForm(),
        keyboard: slot,
        layers,
        ...(o.scroll ? { scrollMemory: o.scroll } : {}),
      };
    },
  };
}
