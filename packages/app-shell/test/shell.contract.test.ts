import { readFileSync } from "node:fs";
import { fakeClock } from "@keel-kit/base/testing/clock";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { msg } from "@keel-kit/copy";
import { describeCatalogConformance } from "@keel-kit/copy/testing";
import { uiRules } from "@keel-kit/ui-guard";
import { expect, it } from "vitest";
import {
  defineApp,
  HISTORY_MODES,
  type Layer,
  layerStep,
  routeCodec,
  shellCopy,
} from "../src/index.ts";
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
  const win = Object.assign(new EventTarget(), {
    location: { href: origin + path },
    history: {
      replaceState() {
        writes.push("replace");
      },
      pushState() {
        writes.push("push");
      },
      back() {
        writes.push("back");
      },
    },
  });
  return {
    writes,
    nav: createHistoryNavigator({
      codec,
      home: "home",
      mode,
      win: win as unknown as Window,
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
    expect(writes).toEqual(["replace", mode === "pages" ? "push" : "replace"]);
    for (const trace of LAYER_TRACES) {
      let stack: readonly Layer[] = [];
      for (const kind of trace.toReversed()) {
        const event = { type: "register", layer: { id: kind, kind, dismiss() {} } } as const;
        stack = layerStep(stack, event, mode, false).stack;
        expect(layerStep(stack, event, mode, false).stack).toBe(stack);
      }
      const next = layerStep(stack, { type: "back" }, mode, false);
      expect(next.effect).toMatchObject({ type: "dismiss", layer: { kind: trace.at(-1) } });
      expect(next.stack).toHaveLength(2);
    }
    expect(layerStep([], { type: "back", standalone: true }, mode, true).effect.type).toBe(
      "exit-guard",
    );
  });
it("uses the strict application profile", () => {
  for (const path of ["react.ts", "shortcuts.ts"]) {
    const text = readFileSync(new URL("../src/" + path, import.meta.url), "utf8");
    for (const rule of uiRules("app", { renderer: "ui-web" }))
      expect(rule.scan({ path, text }), rule.id).toEqual([]);
  }
});
