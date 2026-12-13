// pgWakeups over a fake Listener: notices to wakes, resets to an unbounded wake, reconnects passed on.
import type { Listener } from "@keel-kit/pg-kit/listen";
import { describe, expect, it } from "vitest";
import { pgWakeups } from "../src/index.ts";
import { parseNotice } from "../src/wakeups.ts";

function fakeListener(): Listener & {
  send(channel: string, payload: string): void;
  reconnect(): void;
  readonly channels: number;
} {
  const handlers = new Map<string, Set<(p: string) => void>>();
  const reconnects = new Set<() => void>();
  return {
    listen(channel, fn) {
      const set = handlers.get(channel) ?? new Set();
      handlers.set(channel, set);
      set.add(fn);
      return () => {
        set.delete(fn);
        if (set.size === 0) handlers.delete(channel);
      };
    },
    onReconnect(fn) {
      reconnects.add(fn);
      return () => reconnects.delete(fn);
    },
    async start() {},
    async stop() {},
    send(channel, payload) {
      for (const fn of handlers.get(channel) ?? []) fn(payload);
    },
    reconnect() {
      for (const fn of reconnects) fn();
    },
    get channels() {
      return handlers.size;
    },
  };
}

describe("parseNotice", () => {
  it.each([
    ['{"scope":"s","seq":3}', { scope: "s", seq: 3 }],
    ['{"scope":"s","seq":0,"reset":true}', { scope: "s", seq: 0, reset: true }],
    ["not json", undefined],
    ["[1]", undefined],
    ['{"scope":"","seq":1}', undefined],
    ['{"scope":"s","seq":-1}', undefined],
    ['{"scope":"s","seq":1.5}', undefined],
    ['{"scope":"s"}', undefined],
  ])("%s", (payload, notice) => {
    expect(parseNotice(payload)).toEqual(notice);
  });
});

describe("pgWakeups", () => {
  it("wakes on its channel only, wakes a reset without bound, passes reconnects, and stops", async () => {
    const listener = fakeListener();
    const wakeups = pgWakeups({ listener, channel: "log_wake" });
    const events: unknown[] = [];
    await wakeups.start(
      (scope, seq) => events.push([scope, seq]),
      () => events.push("reconnect"),
    );
    listener.send("log_wake", '{"scope":"a","seq":2}');
    listener.send("other", '{"scope":"b","seq":1}');
    listener.send("log_wake", "noise");
    listener.send("log_wake", '{"scope":"a","seq":0,"reset":true}');
    listener.reconnect();
    expect(events).toEqual([["a", 2], ["a", Number.MAX_SAFE_INTEGER], "reconnect"]);
    await wakeups.stop();
    listener.send("log_wake", '{"scope":"a","seq":3}');
    listener.reconnect();
    expect(events).toHaveLength(3);
    expect(listener.channels).toBe(0);
  });
});
