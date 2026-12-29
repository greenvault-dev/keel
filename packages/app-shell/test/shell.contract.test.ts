import { readFileSync } from "node:fs";
import { fakeClock } from "@keel-kit/base/testing/clock";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { msg } from "@keel-kit/copy";
import { describeCatalogConformance } from "@keel-kit/copy/testing";
import type { Layer } from "@keel-kit/ui-contracts";
import { uiRules } from "@keel-kit/ui-guard";
import { expect, it } from "vitest";
import { defineApp, HISTORY_MODES, layerStep, routeCodec, shellCopy } from "../src/index.ts";
import { memoryNavSource } from "../src/testing/nav-source.ts";
import { memoryNavigator } from "../src/testing/navigator.ts";
import {
  describeNavigatorConformance,
  describeNavSourceConformance,
  LAYER_TRACES,
  ROUTE_TABLE,
} from "../src/testing.ts";
import { type BootResolver, createHistoryNavigator } from "../src/web.ts";

const title = msg(shellCopy, "navigation");
const app = defineApp({
  id: "reader",
  home: "home",
  history: "pages",
  domains: [
    {
      id: "core",
      group: { id: "nav", title, order: 1 },
      pages: [
        { id: "home", title, order: 1, nav: true, path: "/" },
        { id: "settings", title, order: 2, nav: true, path: "/settings" },
      ],
      components: { home: 1, settings: 2 },
    },
  ],
  dynamic: [{ id: "topic", pattern: "/t/:id", component: 3 }],
});
const codec = routeCodec(app);
const origin = "https://app.invalid";
function setup(mode: (typeof HISTORY_MODES)[number], path = "/", boot?: BootResolver) {
  const writes: string[] = [];
  // Like a browser: a move happens later, tells the page where it already is, and stops at the ends.
  const entries: { state: unknown; url: string }[] = [
    { state: null, url: "https://before.invalid/" },
    { state: null, url: origin + path },
  ];
  let at = 1;
  const moves: Promise<void>[] = [];
  function go(delta: number) {
    const move = (async () => {
      await Promise.resolve();
      if (!entries[at + delta]) return;
      at += delta;
      if (at > 0) win.dispatchEvent(new Event("popstate"));
    })();
    moves.push(move);
  }
  function write(kind: "push" | "replace", state: unknown, url?: string | URL | null) {
    writes.push(kind);
    const next = { state, url: url ? new URL(url, origin).href : here().url };
    if (kind === "push") entries.splice(++at, Infinity, next);
    else entries[at] = next;
  }
  function here() {
    const entry = entries[at];
    if (!entry) throw new Error("Left the history");
    return entry;
  }
  const win = Object.assign(new EventTarget(), {
    location: {
      get href() {
        return here().url;
      },
    },
    history: {
      get state() {
        return here().state;
      },
      replaceState: (state: unknown, _: string, url?: string | URL | null) =>
        write("replace", state, url),
      pushState: (state: unknown, _: string, url?: string | URL | null) =>
        write("push", state, url),
      back() {
        writes.push("back");
        go(-1);
      },
      go,
    },
  });
  return {
    writes,
    /** The person presses Back or Forward. */
    async press(this: void, delta: number) {
      go(delta);
      while (moves.length) await moves.shift();
    },
    url: () => here().url.replace(origin, ""),
    left: () => at === 0,
    nav: createHistoryNavigator({
      codec,
      home: "home",
      mode,
      win,
      ...(boot ? { boot } : {}),
    }),
  };
}
describeNavigatorConformance(memoryNavigator, vitestApi);
describeNavigatorConformance(() => setup("pages").nav, vitestApi);
describeNavSourceConformance(() => {
  const source = memoryNavSource();
  return { source, change: () => source.set([]) };
}, vitestApi);
describeCatalogConformance(() => ({ namespaces: [shellCopy] }), vitestApi);
it("roundtrips routes and rejects ambiguous manifests", () => {
  for (const route of ROUTE_TABLE)
    expect(codec.parse(new URL(codec.format(route), origin))).toEqual(route);
  expect(() =>
    defineApp({
      ...app,
      dynamic: [...app.dynamic, { id: "other", pattern: "/t/:name", component: 4 }],
    }),
  ).toThrow();
});
it("waits for readiness and preserves transient links", async () => {
  const clock = fakeClock(),
    ready = Promise.withResolvers<void>(),
    notes: string[] = [];
  const boot: BootResolver = {
    clock,
    ready: ready.promise,
    waitMs: 100,
    resolve: async () => "retry",
    notice: (reason) => notes.push(reason),
  };
  const { nav, writes } = setup("pages", "/t/3", boot);
  await clock.advance(99);
  expect(notes).toEqual([]);
  ready.resolve();
  await nav.ready;
  expect(notes).toEqual(["retry"]);
  expect(writes).toEqual([]);
  const unknown = setup("pages", "/bad", boot);
  await unknown.nav.ready;
  expect(notes.at(-1)).toBe("unknown");
  expect(unknown.nav.current().page).toBe("home");
});
for (const mode of HISTORY_MODES)
  it("dismisses a single layer before " + mode + " history", () => {
    const { nav, writes } = setup(mode);
    nav.go({ page: "settings", params: {}, search: {} });
    // The first page gets its entry below before a second page follows.
    expect(writes).toEqual(
      mode === "pages" ? ["replace", "replace", "push", "push"] : ["replace", "replace"],
    );
    for (const trace of LAYER_TRACES) {
      let stack: readonly Layer[] = [];
      for (const kind of trace.toReversed()) {
        const event = { type: "register", layer: { id: kind, kind, dismiss() {} } } as const;
        stack = layerStep(stack, event, mode, false).stack;
        expect(layerStep(stack, event, mode, false).stack).toBe(stack);
      }
      const next = layerStep(stack, { type: "back" }, mode, false);
      expect(next.effect).toMatchObject({ type: "dismiss", layer: { kind: trace.at(-1) } });
      // Its owner takes it out, and may ask first.
      expect(next.stack).toBe(stack);
    }
    expect(layerStep([], { type: "back", standalone: true }, mode, true).effect.type).toBe(
      "exit-guard",
    );
  });
it("closes a layer on Back and keeps every page in the history", async () => {
  const { nav, press, url, left } = setup("pages");
  await nav.ready;
  const open = (dismissible = true) => {
    const cancel = nav.layers?.register({
      id: "options",
      kind: "sheet",
      dismissible,
      dismiss: () => cancel?.(),
    });
    return cancel;
  };
  nav.go({ page: "topic", params: { id: "one" }, search: {} });
  nav.go({ page: "topic", params: { id: "two" }, search: {} });
  open();
  await press(-1);
  expect(url()).toBe("/t/two");
  await press(-1);
  expect(url()).toBe("/t/one");
  expect(nav.current().params.id).toBe("one");
  // Forward is still there, and closes a layer too.
  open();
  await press(1);
  expect(url()).toBe("/t/one");
  await press(1);
  expect(url()).toBe("/t/two");

  const locked = open(false);
  await press(-1);
  expect(url()).toBe("/t/two");
  locked?.();

  await press(-1);
  await press(-1);
  expect(url()).toBe("/");
  expect(left()).toBe(false);
  await press(-1);
  expect(left()).toBe(true);
});
it("keeps the way forward when a layer opens on the first page", async () => {
  const { nav, press, url, left } = setup("pages");
  await nav.ready;
  nav.go({ page: "settings", params: {}, search: {} });
  await press(-1);
  const cancel = nav.layers?.register({ id: "menu", kind: "menu", dismiss: () => cancel?.() });
  await press(-1);
  expect(url()).toBe("/");
  await press(1);
  expect(url()).toBe("/settings");
  await press(-1);
  await press(-1);
  expect(left()).toBe(true);
});
it("closes a layer on the first page, then leaves", async () => {
  for (const mode of HISTORY_MODES) {
    const { nav, press, url, left } = setup(mode, "/settings");
    await nav.ready;
    const cancel = nav.layers?.register({
      id: "menu",
      kind: "menu",
      // A write while the browser is still on its way back lands on the page's own entry.
      dismiss() {
        cancel?.();
        nav.go({ page: "settings", params: {}, search: { from: "menu" } }, { replace: true });
      },
    });
    await press(-1);
    expect(left()).toBe(false);
    expect(url()).toBe("/settings?from=menu");
    await press(-1);
    expect(left()).toBe(true);
  }
});
it("uses the strict application profile", () => {
  for (const path of ["react.ts", "shortcuts.ts"]) {
    const text = readFileSync(new URL("../src/" + path, import.meta.url), "utf8");
    for (const rule of uiRules("app", { renderer: "ui-web" }))
      expect(rule.scan({ path, text }), rule.id).toEqual([]);
  }
});
