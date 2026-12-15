import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { fakeViewport } from "@keel-kit/ui-contracts/testing/viewport";
import { expect, it } from "vitest";
import { z } from "zod";
import { createKeyboardSlot, formForWidth, storedItem } from "../src/index.ts";
import { memoryFormSource } from "../src/testing/form-source.ts";
import { memoryStorage } from "../src/testing/key-value-storage.ts";
import {
  describeFormSourceConformance,
  describeKeyValueStorageConformance,
  KEYBOARD_TRACES,
} from "../src/testing.ts";
import { browserStorage, tabId } from "../src/web.ts";

describeKeyValueStorageConformance(memoryStorage, vitestApi);
describeFormSourceConformance(() => {
  const source = memoryFormSource("phone");
  return { source, change: () => source.set(source.get() === "phone" ? "desktop" : "phone") };
}, vitestApi);

it("does not flash zero or resurrect an evicted lease", () => {
  const viewport = fakeViewport();
  const slot = createKeyboardSlot(viewport, { defaultHeight: 300 });
  const seen: number[] = [];
  const stop = slot.subscribe(() => seen.push(slot.inset));
  const leases = new Map<string, () => void>();
  for (const [op, owner, inset] of KEYBOARD_TRACES) {
    if (typeof op === "number") viewport.emit({ keyboard: op });
    else if (op.startsWith("release")) leases.get(op.slice(-1))?.();
    else
      leases.set(
        op.slice(-1),
        slot.hold(op.slice(-1), op.startsWith("freeze") ? "freeze" : "default"),
      );
    expect([slot.owner, slot.inset]).toEqual([owner, inset]);
  }
  stop();
  expect(seen).toEqual([300, 320, 320, 0]);
});
it("checks persisted JSON and preserves a good value on invalid writes", () => {
  const s = memoryStorage({ key: "{" });
  const item = storedItem(s, "key", z.number().positive());
  expect(item.load()).toBeUndefined();
  s.set("key", "false");
  expect(item.load()).toBeUndefined();
  item.save(4);
  item.save(-1);
  expect(item.load()).toBe(4);
  item.clear();
  expect(item.load()).toBeUndefined();
});
it("uses the shared width boundary and a session-scoped id", () => {
  expect([767, 768, 769].map(formForWidth)).toEqual(["phone", "desktop", "desktop"]);
  let n = 0;
  const random = { bytes: (size: number) => new Uint8Array(size).fill(++n) };
  const a = memoryStorage();
  const id = tabId(a, random);
  expect(tabId(a, random)).toBe(id);
  expect(tabId(memoryStorage(), random)).not.toBe(id);
  expect(
    browserStorage("local", {
      get localStorage(): never {
        throw new Error("blocked");
      },
      get sessionStorage(): never {
        throw new Error("blocked");
      },
    }),
  ).toBeNull();
});
