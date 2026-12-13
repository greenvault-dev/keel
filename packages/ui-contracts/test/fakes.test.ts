import { InvariantError } from "@keel-kit/result/invariant";
import { describe, expect, it } from "vitest";
import { anchorRef, memoryScrollMemory, SCROLL_MEMORY_LIMIT } from "../src/index.ts";
import { memoryFontSource } from "../src/testing/font-source.ts";
import { recordingHighlighter } from "../src/testing/highlighter.ts";
import { fakeMaterialHost } from "../src/testing/material-host.ts";
import { memoryPreferenceStore } from "../src/testing/preference-store.ts";
import { fakeViewport, VIEWPORT_DEFAULT } from "../src/testing/viewport.ts";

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
