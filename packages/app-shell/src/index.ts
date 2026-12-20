import type { Cancel } from "@keel-kit/base";
import type { Label, MessageRef } from "@keel-kit/copy";
import type { LogFeed, LogRow } from "@keel-kit/event-log/feed";
import type { Form, Variant } from "@keel-kit/ui-contracts";
export interface PageSpec<I extends string> {
  id: string;
  path: `/${string}`;
  title: MessageRef;
  icon?: I;
  order: number;
  nav: boolean;
  forms?: readonly Form[];
}
export interface DomainModule<I extends string, C> {
  id: string;
  group: NavGroup;
  pages: readonly PageSpec<I>[];
  components: Record<string, C>;
  settings?: readonly SettingsSection<C>[];
}
export interface DynamicRoute<C> {
  id: string;
  pattern: `/${string}:${string}`;
  component: C;
}
export interface NavSource<I extends string> {
  id: string;
  group: NavGroup;
  entries(): readonly NavEntry<I>[];
  subscribe(cb: () => void): Cancel;
} // NavEntry.title: Label
export const CHAT_PLACEMENTS = ["dock", "home"] as const;
export const HISTORY_MODES = ["pages", "dismiss-only"] as const;
export interface AppManifest<I extends string, C> {
  id: string;
  home: string;
  domains: readonly DomainModule<I, C>[];
  dynamic?: readonly DynamicRoute<C>[];
  chat?: { placement: Record<Form, (typeof CHAT_PLACEMENTS)[number]>; title: MessageRef };
  history: (typeof HISTORY_MODES)[number];
}
export interface Route {
  page: string;
  params: Record<string, string>;
  search: Record<string, string>;
}
export interface RouteCodec {
  parse(url: URL): Route | undefined;
  format(r: Route): string;
}
export const LAYER_KINDS = ["drawer", "dock", "aside", "sheet", "peek", "menu", "overlay"] as const;
export interface ProductEvents {
  subscribe(prefix: string, cb: (r: LogRow) => void): Cancel;
  subscribeReset(cb: () => void): Cancel;
}
export interface PageContext {
  params: Route["params"];
  search: Route["search"];
  events?: ProductEvents;
  open(page: string, params?: Record<string, string>, search?: Record<string, string>): void;
  back(fallback: string): void;
}
export interface Navigator {
  layers?: LayerHost;
  current(): Route;
  go(r: Route, o?: { replace?: boolean }): void;
  back(fallback: string): void;
  subscribe(cb: () => void): Cancel;
}
export const DOCK_WIDTH = { min: 320, max: 640, initial: 380 } as const;
export const DockFailures: Failures<{ not_mounted: {}; no_chat: {} }> = defineFailures({
  not_mounted: z.object({}),
  no_chat: z.object({}),
});
export type DockFailure = FailureOf<typeof DockFailures>;
export interface ChatDock {
  open(): Result<void, DockFailure>;
  focusComposer(prefill?: string): Result<void, DockFailure>;
  attach(h: ComposerHandle): Cancel;
}

import { type CopyNamespace, defineCopy } from "@keel-kit/copy";
import {
  defineFailures,
  err,
  type FailureOf,
  type Failures,
  invariant,
  ok,
  type Result,
} from "@keel-kit/result";
import { compareSheetLayers, sheetRank } from "@keel-kit/ui-contracts";
import { z } from "zod";
export type HistoryMode = (typeof HISTORY_MODES)[number];
export interface NavGroup {
  id: string;
  title: MessageRef;
  order: number;
}
export interface NavEntry<I extends string> {
  id: string;
  title: Label;
  icon?: I;
  route: Route;
  order: number;
}
export interface SettingsSection<C> {
  id: string;
  title: MessageRef;
  order: number;
  component: C;
}
export interface ComposerHandle {
  focus(prefill?: string): void;
}
const messages = {
  navigation: "Navigation",
  menu: "Menu",
  chat: "Chat",
  back: "Back",
  close: "Close",
  resize: "Resize chat",
  resizePage: "Resize page",
  settings: "Settings",
  error: "This page could not open",
  unknown: "Page not found",
  retry: "Retry",
  shortcuts: "Keyboard shortcuts",
  exit: "Leave the app?",
} as const;
export const shellCopy: CopyNamespace<"shell", typeof messages> = defineCopy({
  id: "shell",
  baseLocale: "en",
  messages,
  translations: {
    de: {
      navigation: "Navigation",
      menu: "Menü",
      chat: "Chat",
      back: "Zurück",
      close: "Schließen",
      resize: "Chatgröße ändern",
      resizePage: "Seitengröße ändern",
      settings: "Einstellungen",
      error: "Diese Seite konnte nicht geöffnet werden",
      unknown: "Seite nicht gefunden",
      retry: "Erneut versuchen",
      shortcuts: "Tastenkürzel",
      exit: "App verlassen?",
    },
  },
});

type Manifest = AppManifest<string, unknown>;
function routes(app: Manifest) {
  return [
    ...app.domains.flatMap((d) => d.pages.map((p) => ({ id: p.id, path: p.path, dynamic: false }))),
    ...(app.dynamic ?? []).map((d) => ({ id: d.id, path: d.pattern, dynamic: true })),
  ].map((r) => ({ ...r, parts: r.path.split("/").slice(1) }));
}
export function defineApp<const M extends Manifest>(app: M): M {
  const ids = new Set<string>(),
    pages = routes(app);
  function unique(id: string) {
    invariant(id.trim() && !ids.has(id), "Blank or duplicate id: " + id);
    ids.add(id);
  }
  for (const d of app.domains) {
    unique(d.id);
    for (const p of d.pages)
      invariant(
        Object.hasOwn(d.components, p.id) && d.components[p.id] != null,
        "Missing component for " + p.id,
      );
    for (const section of d.settings ?? []) unique(section.id);
  }
  invariant(
    pages.some((p) => !p.dynamic && p.id === app.home),
    "Unknown home page",
  );
  for (const [i, page] of pages.entries()) {
    unique(page.id);
    const keys = page.parts.filter((p) => p.startsWith(":"));
    invariant(
      page.dynamic === keys.length > 0 &&
        keys.every((k) => /^:[\w-]+$/u.test(k)) &&
        new Set(keys).size === keys.length,
      "Invalid route parameters",
    );
    invariant(
      page.path === "/" ||
        page.parts.every(
          (p) =>
            p && p !== "." && p !== ".." && !/[?#%\\:]/u.test(p.slice(p.startsWith(":") ? 1 : 0)),
        ),
      "Invalid page path",
    );
    for (const prior of pages.slice(0, i)) {
      invariant(
        prior.parts.length !== page.parts.length ||
          page.parts.some((p, j) => {
            const other = prior.parts[j] ?? "";
            return p !== other && (!p || !other || (!p.startsWith(":") && !other.startsWith(":")));
          }),
        "Ambiguous route " + page.path,
      );
    }
  }
  return app;
}
export function routeCodec(app: Manifest): RouteCodec {
  const table = routes(defineApp(app));
  return {
    parse(url) {
      let parts: string[];
      try {
        parts = url.pathname
          .split("/")
          .slice(1)
          .map((p) => decodeURIComponent(p));
      } catch {
        return undefined;
      }
      for (const page of table) {
        if (page.parts.length !== parts.length) continue;
        const params = new Map<string, string>();
        if (
          page.parts.every((p, i) => {
            const value = parts[i] ?? "";
            if (!p.startsWith(":")) return value === p;
            if (!value) return false;
            params.set(p.slice(1), value);
            return true;
          })
        )
          return {
            page: page.id,
            params: Object.fromEntries(params),
            search: Object.fromEntries(url.searchParams),
          };
      }
      return undefined;
    },
    format(route) {
      const page = table.find((p) => p.id === route.page);
      invariant(page, "Unknown page " + route.page);
      const keys = page.parts.filter((p) => p.startsWith(":"));
      invariant(keys.length === Object.keys(route.params).length, "Wrong number of parameters");
      const path = page.parts
        .map((p) => {
          if (!p.startsWith(":")) return encodeURIComponent(p);
          const key = p.slice(1),
            value = route.params[key];
          invariant(
            Object.hasOwn(route.params, key) && value && value !== "." && value !== "..",
            "Missing or invalid parameter " + p,
          );
          return encodeURIComponent(value);
        })
        .join("/");
      const search = new URLSearchParams(route.search).toString();
      return "/" + path + (search ? "?" + search : "");
    },
  };
}
export interface Layer {
  id: string;
  kind: (typeof LAYER_KINDS)[number];
  rank?: number;
  sheetKind?: Variant<"sheet">;
  dismiss(): void;
}
export type LayerEvent =
  | { type: "register"; layer: Layer }
  | { type: "remove"; id: string }
  | { type: "back"; standalone?: boolean };
export type LayerEffect =
  | { type: "none" | "history" | "exit-guard" }
  | { type: "dismiss"; layer: Layer };
function priority(layer: Layer) {
  switch (layer.kind) {
    case "overlay":
      return 4;
    case "peek":
    case "menu":
      return 3;
    case "sheet":
      return 2;
    default:
      return 1;
  }
}
export function layerStep(
  stack: readonly Layer[],
  e: LayerEvent,
  mode: HistoryMode,
  atRoot: boolean,
): { stack: readonly Layer[]; effect: LayerEffect } {
  const none = { type: "none" } as const;
  if (e.type === "remove") return { stack: stack.filter((l) => l.id !== e.id), effect: none };
  if (e.type === "register") {
    if (stack.some((l) => l.id === e.layer.id)) return { stack, effect: none };
    const ranked = [...stack, e.layer].map((layer, seq) => ({
      layer,
      seq,
      rank: sheetRank(layer.sheetKind ?? "modal", layer.rank),
    }));
    return {
      stack: ranked
        .toSorted((a, b) => priority(a.layer) - priority(b.layer) || compareSheetLayers(a, b))
        .map((r) => r.layer),
      effect: none,
    };
  }
  const layer = stack.at(-1);
  if (layer) return { stack: stack.slice(0, -1), effect: { type: "dismiss", layer } };
  return {
    stack,
    effect: {
      type:
        atRoot && e.standalone ? "exit-guard" : mode === "pages" && !atRoot ? "history" : "none",
    },
  };
}
export function productEventsFromFeed(feed: LogFeed): ProductEvents {
  return {
    subscribe(prefix, cb) {
      return feed.subscribe({
        onRows(rows) {
          for (const r of rows) {
            const b = r.body;
            if (
              b &&
              typeof b === "object" &&
              !Array.isArray(b) &&
              typeof b.type === "string" &&
              b.type.startsWith(prefix)
            )
              cb(r);
          }
        },
        onReset() {},
        onPhase() {},
      });
    },
    subscribeReset(cb) {
      return feed.subscribe({ onRows() {}, onReset: cb, onPhase() {} });
    },
  };
}
export function createChatDock(enabled: boolean, reveal: () => void): ChatDock {
  let handle: ComposerHandle | undefined;
  function open() {
    if (!enabled) return err(DockFailures.make("no_chat", "Chat not configured"));
    if (!handle) return err(DockFailures.make("not_mounted", "Composer unavailable"));
    reveal();
    return ok();
  }
  return {
    open,
    focusComposer(prefill) {
      const r = open();
      if (r.ok) handle?.focus(prefill);
      return r;
    },
    attach(h) {
      handle = h;
      return () => {
        if (handle === h) handle = undefined;
      };
    },
  };
}
export interface LayerHost {
  register(layer: Layer): Cancel;
  dismiss(): boolean;
}
export function createLayerHost(mode: HistoryMode): LayerHost {
  let stack: readonly Layer[] = [];
  return {
    register(layer) {
      const previous = stack;
      stack = layerStep(stack, { type: "register", layer }, mode, false).stack;
      if (previous === stack) return () => {};
      return () => {
        if (stack.includes(layer))
          stack = layerStep(stack, { type: "remove", id: layer.id }, mode, false).stack;
      };
    },
    dismiss() {
      const next = layerStep(stack, { type: "back" }, mode, false);
      stack = next.stack;
      if (next.effect.type !== "dismiss") return false;
      next.effect.layer.dismiss();
      return true;
    },
  };
}
