import { describe, expect, it } from "vitest";
import { createChoiceSession } from "../src/choice.ts";
import type { LocaleChoice, LocaleStore } from "../src/index.ts";
import { memoryLocaleStore } from "../src/testing/locale-store.ts";

/** A store whose load answers only when the test says so. */
function heldStore(answer: LocaleChoice | null): LocaleStore & { release(): void } {
  const gate = Promise.withResolvers<void>();
  return {
    load: async () => {
      await gate.promise;
      return answer;
    },
    save: async () => {},
    release: () => gate.resolve(),
  };
}

describe("choice session", () => {
  it("is system and ready at once without a store", () => {
    expect(createChoiceSession(undefined).snapshot()).toEqual({
      choice: { locale: "system" },
      ready: true,
    });
  });

  it("applies the stored choice once read", async () => {
    const session = createChoiceSession(memoryLocaleStore({ locale: "de" }));
    expect(session.snapshot()).toEqual({ choice: { locale: "system" }, ready: false });
    let calls = 0;
    session.subscribe(() => {
      calls += 1;
    });
    await session.load();
    expect(session.snapshot()).toEqual({ choice: { locale: "de" }, ready: true });
    expect(calls).toBe(1);
  });

  it("keeps a pick made before the store answers", async () => {
    const store = heldStore({ locale: "de" });
    const session = createChoiceSession(store);
    const loading = session.load();
    await session.set({ locale: "en" });
    store.release();
    await loading;
    expect(session.snapshot()).toEqual({ choice: { locale: "en" }, ready: true });
  });

  it("saves a pick", async () => {
    const store = memoryLocaleStore();
    await createChoiceSession(store).set({ locale: "de" });
    expect(await store.load()).toEqual({ locale: "de" });
  });

  it("stores the latest pick when an earlier save is still running", async () => {
    const gate = Promise.withResolvers<void>();
    let stored: LocaleChoice | null = null;
    let calls = 0;
    const store: LocaleStore = {
      load: async () => stored,
      save: async (c) => {
        calls += 1;
        if (calls === 1) await gate.promise;
        stored = c;
      },
    };
    const session = createChoiceSession(store);
    const first = session.set({ locale: "de" });
    const second = session.set({ locale: "en" });
    expect(session.snapshot().choice).toEqual({ locale: "en" });
    gate.resolve();
    await Promise.all([first, second]);
    expect(stored).toEqual({ locale: "en" });
  });

  it("rejects only the pick whose save failed, and keeps saving later picks", async () => {
    let stored: LocaleChoice | null = null;
    const store: LocaleStore = {
      load: async () => stored,
      save: async (c) => {
        if (c.locale === "de") throw new Error("disk full");
        stored = c;
      },
    };
    const session = createChoiceSession(store);
    const first = session.set({ locale: "de" });
    const second = session.set({ locale: "en" });
    await expect(first).rejects.toThrow("disk full");
    await expect(second).resolves.toBeUndefined();
    expect(stored).toEqual({ locale: "en" });
  });

  it("stays on system and reports a failed or invalid read", async () => {
    const errors: unknown[] = [];
    const failing: LocaleStore = {
      load: () => Promise.reject(new Error("unreadable")),
      save: async () => {},
    };
    const a = createChoiceSession(failing, (e) => errors.push(e));
    await a.load();
    const b = createChoiceSession(memoryLocaleStore({ locale: "xx-invalid-" }), (e) =>
      errors.push(e),
    );
    await b.load();
    expect(a.snapshot()).toEqual({ choice: { locale: "system" }, ready: true });
    expect(b.snapshot()).toEqual({ choice: { locale: "system" }, ready: true });
    expect(errors).toHaveLength(2);
  });

  it("reads the store once", async () => {
    let loads = 0;
    const store: LocaleStore = {
      load: async () => {
        loads += 1;
        return null;
      },
      save: async () => {},
    };
    const session = createChoiceSession(store);
    await Promise.all([session.load(), session.load()]);
    expect(loads).toBe(1);
  });
  it("names the canonical tag when a pick is not written canonically", async () => {
    const session = createChoiceSession(undefined);
    await expect(session.set({ locale: "de-ch" })).rejects.toThrow('write "de-CH"');
    await expect(session.set({ locale: "not a tag" })).rejects.toThrow("neither a BCP 47");
    expect(session.snapshot().choice).toEqual({ locale: "system" });
  });
});
