import { InvariantError } from "@keel-kit/result/invariant";
import { describe, expect, it } from "vitest";
import {
  anchorRef,
  memoryScrollMemory,
  SCROLL_MEMORY_LIMIT,
  themeChoiceSchema,
} from "../src/index.ts";
import { memoryFontSource } from "../src/testing/font-source.ts";
import { recordingHighlighter } from "../src/testing/highlighter.ts";
import { fakeMaterialHost } from "../src/testing/material-host.ts";
import { memoryPreferenceStore } from "../src/testing/preference-store.ts";
import { fakeViewport, VIEWPORT_DEFAULT } from "../src/testing/viewport.ts";

/** What a store loads from raw stored data: the choice, or null. */
function read(raw: unknown): unknown {
  const r = themeChoiceSchema.safeParse(raw);
  return r.success ? r.data : null;
}

describe("the fakes' own handles", () => {
  it("recordingHighlighter records calls in order", () => {
    const h = recordingHighlighter();
    const a = anchorRef("a");
    h.highlight(a, 1500);
    h.scrollTo(a);
    expect(h.calls).toEqual([
      { op: "highlight", anchor: a, ms: 1500 },
      { op: "scrollTo", anchor: a },
    ]);
    expect(h.highlighted()).toEqual([a]);
  });

  it("fakeMaterialHost tells each live handle when it goes solid", () => {
    const host = fakeMaterialHost();
    const applied: string[] = [];
    const cancel = host.register({ id: "bar", apply: (m) => applied.push(m) }, "frost", 2);
    host.solid(true);
    expect(applied).toEqual(["frost", "solid"]);
    expect(host.granted("bar")).toBe("solid");
    cancel();
    expect(host.registered()).toEqual([]);
    expect(host.granted("bar")).toBeUndefined();
  });

  it("memoryPreferenceStore records saves and starts from its seed", async () => {
    const store = memoryPreferenceStore({ theme: "ledger", mode: "light" });
    expect(await store.load()).toEqual({ theme: "ledger", mode: "light" });
    await store.save({ theme: "rounded", mode: "system" });
    expect(store.saved).toEqual([{ theme: "rounded", mode: "system" }]);
  });

  it("themeChoiceSchema reads a stored choice and refuses anything else", () => {
    expect(read({ theme: "ledger", mode: "system", extra: 1 })).toEqual({
      theme: "ledger",
      mode: "system",
    });
    for (const bad of [
      null,
      "ledger",
      { theme: "", mode: "dark" },
      { theme: "x", mode: "dim" },
      { mode: "light" },
    ])
      expect(read(bad)).toBeNull();
  });

  it("memoryFontSource loads each family once", async () => {
    const fonts = memoryFontSource();
    const face = { family: "Sample Sans", fallback: ["sans-serif"] };
    await fonts.load([face, face]);
    await fonts.load([face]);
    expect(fonts.loaded).toEqual([face]);
  });

  it("fakeViewport keeps what it emitted", () => {
    const viewport = fakeViewport();
    viewport.emit({ keyboard: 300 });
    expect(viewport.current()).toEqual({ ...VIEWPORT_DEFAULT, keyboard: 300 });
  });

  it("fakeMaterialHost refuses a material outside the set and a priority that is not finite", () => {
    const host = fakeMaterialHost();
    const handle = { id: "bar", apply: (): void => undefined };
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- an untyped caller's material
    expect(() => host.register(handle, "glass" as "frost", 1)).toThrow(/material "glass"/);
    expect(() => host.register(handle, "frost", Number.NaN)).toThrow(InvariantError);
    expect(host.registered()).toEqual([]);
  });

  it("fakeMaterialHost refuses a second live handle under an id in use, so the budget holds", () => {
    const host = fakeMaterialHost({ frostBudget: 1 });
    const seen: string[] = [];
    const first = { id: "sheet", apply: (m: string): number => seen.push(`first:${m}`) };
    const second = { id: "sheet", apply: (m: string): number => seen.push(`second:${m}`) };
    const cancelFirst = host.register(first, "frost", 1);
    expect(() => host.register(second, "frost", 2)).toThrow(
      /handle id "sheet" is already registered/,
    );
    expect(seen).toEqual(["first:frost"]);
    expect(host.registered().map((r) => r.handle)).toEqual([first]);
    // The same handle may register again, and the id is free once its registration is cancelled.
    const cancelAgain = host.register(first, "hairline", 1);
    expect(seen).toEqual(["first:frost", "first:hairline"]);
    cancelFirst();
    expect(host.registered().map((r) => r.handle)).toEqual([first]);
    cancelAgain();
    host.register(second, "frost", 2);
    expect(seen.at(-1)).toBe("second:frost");
  });

  it.each([
    ["a negative height", { height: -5 }, /height -5/],
    ["a keyboard that is not a number", { keyboard: Number.NaN }, /keyboard NaN/],
    ["a negative inset", { safe: { top: 0, right: 0, bottom: -1, left: 0 } }, /safe.bottom -1/],
  ] as const)("fakeViewport refuses %s, at start and on emit", (_name, bad, message) => {
    expect(() => fakeViewport(bad)).toThrow(message);
    const v = fakeViewport();
    expect(() => v.emit(bad)).toThrow(InvariantError);
    expect(v.current()).toEqual(VIEWPORT_DEFAULT);
  });

  it("memoryPreferenceStore.fail takes only a boolean", async () => {
    const store = memoryPreferenceStore({ theme: "paper", mode: "light" });
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- an untyped caller's flag
    expect(() => store.fail("off" as unknown as boolean)).toThrow(
      /fail\("off"\) takes true or false/,
    );
    expect(await store.load()).toEqual({ theme: "paper", mode: "light" });
  });

  it("memoryScrollMemory forgets the key used longest ago past its limit", () => {
    const memory = memoryScrollMemory({ limit: 2 });
    memory.set("a", 1);
    memory.set("b", 2);
    expect(memory.get("a")).toBe(1);
    memory.set("c", 3);
    expect([memory.get("a"), memory.get("b"), memory.get("c")]).toEqual([1, undefined, 3]);
  });

  it("memoryScrollMemory keeps at most its default limit", () => {
    const memory = memoryScrollMemory();
    for (let i = 0; i <= SCROLL_MEMORY_LIMIT; i += 1) memory.set(`page-${i}`, i);
    expect(memory.get("page-0")).toBeUndefined();
    expect(memory.get(`page-${SCROLL_MEMORY_LIMIT}`)).toBe(SCROLL_MEMORY_LIMIT);
  });

  it.each([0, -1, 1.5, Number.NaN])("memoryScrollMemory refuses the limit %s", (limit) => {
    expect(() => memoryScrollMemory({ limit })).toThrow(InvariantError);
  });
});
