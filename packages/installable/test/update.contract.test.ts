import { fakeClock } from "@keel-kit/base/testing/clock";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { describeCatalogConformance } from "@keel-kit/copy/testing";
import { expect, it } from "vitest";
import {
  createReloadHolds,
  createUpdater,
  decideUpdate,
  installableCopy,
  installState,
  strategyFor,
} from "../src/index.ts";
import { memoryPushApi } from "../src/testing/push-api.ts";
import { memoryUpdateSource } from "../src/testing/update-source.ts";
import { fakeWorkerContainer } from "../src/testing/worker-container.ts";
import {
  describePushApiConformance,
  describeUpdateSourceConformance,
  STRATEGY_TABLE,
  UPDATE_TABLE,
} from "../src/testing.ts";
import { createPresenceReporter, guardReload, workerUpdateSource } from "../src/web.ts";

describeCatalogConformance(() => ({ namespaces: [installableCopy] }), vitestApi);
describePushApiConformance(memoryPushApi, vitestApi);
describeUpdateSourceConformance(memoryUpdateSource, vitestApi);
function setup(auto = false) {
  const fake = fakeWorkerContainer(auto),
    clock = fakeClock();
  fake.offer("b");
  return {
    fake,
    clock,
    source: workerUpdateSource({
      container: fake.container,
      current: "a",
      clock,
      scriptUrl: "sw.js",
    }),
  };
}
describeUpdateSourceConformance(() => setup(true).source, vitestApi);
it("waits for control, handles replacement and respects the deadline", async () => {
  const { source, clock, fake } = setup();
  expect(await source.check()).toBe("b");
  fake.offer("c");
  expect((await source.activate("b")).ok).toBe(false);
  expect(await source.check()).toBe("c");
  const timeout = source.activate("c");
  await clock.advance(0);
  await clock.advance(15000);
  expect(await timeout).toMatchObject({ ok: false, error: { kind: "timeout" } });
  const stale = source.activate("c");
  await clock.advance(0);
  fake.redundant();
  expect(await stale).toMatchObject({ ok: false, error: { kind: "redundant" } });
  fake.offer("a");
  expect(await source.check()).toBeUndefined();
  expect(fake.requested.at(-1)).toBe("a");
});
it("checks update, install and strategy tables", () => {
  for (const [f, d] of UPDATE_TABLE) expect(decideUpdate(f)).toBe(d);
  for (const [path, method, mode, d] of STRATEGY_TABLE) {
    const origin = "https://app.invalid";
    expect(
      strategyFor({ url: new URL(path, origin), method, mode }, origin, {
        build: "b",
        assets: ["/assets/"],
        networkFirst: ["/public/"],
      }),
    ).toBe(d);
  }
  for (const [standalone, ios, deferredPrompt, dismissed, state] of [
    [true, true, true, true, "installed"],
    [false, true, false, false, "ios-guide"],
    [false, false, true, false, "available"],
    [false, false, false, false, "unsupported"],
    [false, false, true, true, "dismissed"],
  ] as const)
    expect(installState({ standalone, ios, deferredPrompt, dismissed })).toBe(state);
});
it("keeps overlapping holds and reloads once per target and chunk failure", async () => {
  let count = 0;
  const holds = createReloadHolds(),
    a = holds.hold("draft"),
    b = holds.hold("draft");
  const updater = createUpdater({
    source: memoryUpdateSource(),
    policy: "at-safe-moment",
    clock: fakeClock(),
    storage: null,
    holds,
    reload() {
      count++;
    },
  });
  await updater.trigger("startup");
  a();
  a();
  expect(count).toBe(0);
  b();
  await updater.trigger("focus");
  expect(count).toBe(0);
  await updater.trigger("hidden");
  expect(count).toBe(1);
  updater.onChunkError();
  updater.onChunkError();
  expect(count).toBe(2);
});
it("reports visible beats and pagehide keepalive", async () => {
  const win = Object.assign(new EventTarget(), {
      document: Object.assign(new EventTarget(), { hidden: false }),
    }),
    clock = fakeClock(),
    calls: boolean[][] = [];
  const stop = createPresenceReporter({
    win,
    clock,
    tab: "test",
    async post(r, o) {
      calls.push([r.visible, o.keepalive]);
    },
  });
  await clock.advance(20000);
  win.document.hidden = true;
  await clock.advance(20000);
  win.dispatchEvent(new Event("pagehide"));
  stop();
  expect(calls).toEqual([
    [true, false],
    [true, false],
    [false, true],
  ]);
});

it("guards leaving until the final browser hold is released", () => {
  const win = new EventTarget();
  const leave = () => win.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  const holds = createReloadHolds();
  const guard = guardReload(win, holds);
  const a = guard("draft"),
    b = guard("upload");
  expect(holds.reasons()).toEqual(["draft", "upload"]);
  a();
  a();
  expect(leave()).toBe(false);
  expect(holds.reasons()).toEqual(["upload"]);
  b();
  expect(leave()).toBe(true);
  expect(holds.reasons()).toEqual([]);
});
