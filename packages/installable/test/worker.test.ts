import { expect, it } from "vitest";
import { installWorker } from "../src/worker.ts";

it("validates push data and sends only known actions to the visible window", async () => {
  const posted: unknown[] = [],
    shown: NotificationOptions[] = [];
  const scope = Object.assign(new EventTarget(), {
    async skipWaiting() {},
    caches: {},
    async fetch() {
      throw new Error("unexpected fetch");
    },
    location: { origin: "https://app.invalid" },
    registration: {
      async showNotification(_title: string, o: NotificationOptions) {
        shown.push(o);
      },
    },
    clients: {
      async matchAll() {
        return [
          { visibilityState: "hidden" },
          {
            visibilityState: "visible",
            postMessage: (v: unknown) => posted.push(v),
            async focus() {},
          },
        ];
      },
    },
  });
  const fallback = { kind: "alert", title: "News", body: "", url: "/" } as const;
  installWorker(
    { cachePrefix: "test-", plan: { build: "b" }, fallback, actionIds: ["view"] },
    scope,
  );
  let task: Promise<unknown> = Promise.resolve();
  function fire(type: string, event: object) {
    scope.dispatchEvent(
      Object.assign(new Event(type), event, {
        waitUntil(p: Promise<unknown>) {
          task = p;
        },
      }),
    );
    return task;
  }
  await fire("push", { data: { json: () => JSON.parse("!") } });
  await fire("push", { data: { json: () => ({ ...fallback, url: "//other.invalid/" }) } });
  expect(shown.map((x) => x.data)).toEqual([fallback, fallback]);
  await fire("push", {
    data: {
      json: () => ({
        ...fallback,
        url: "/topic",
        actions: [
          { action: "view", title: "View" },
          { action: "bad", title: "unknown" },
        ],
        data: { topic: "one" },
      }),
    },
  });
  expect(shown.at(-1)).toMatchObject({ actions: [{ action: "view", title: "View" }] });
  await fire("notificationclick", {
    notification: { data: shown.at(-1)?.data, close() {} },
    action: "view",
  });
  expect(posted).toMatchObject([{ path: "/topic", action: "view", data: { topic: "one" } }]);
});
