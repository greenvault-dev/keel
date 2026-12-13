// The seam contracts can fail: each broken implementation below breaks one rule, and the case for that rule
// turns red while the fakes stay green.
import { isDeepStrictEqual } from "node:util";
import type { Cancel } from "@keel-kit/base";
import type { CaseContext, Contract } from "@keel-kit/contract-kit";
import type { FontFace, Material } from "@keel-kit/tokens";
import { describe, expect, it } from "vitest";
import type { MaterialHandle, PreferenceStore, ThemeChoice, Viewport } from "../src/index.ts";
import { memoryFontSource } from "../src/testing/font-source.ts";
import { fakeMaterialHost } from "../src/testing/material-host.ts";
import { memoryPreferenceStore } from "../src/testing/preference-store.ts";
import { fakeViewport, VIEWPORT_DEFAULT } from "../src/testing/viewport.ts";
import {
  fontSourceContract,
  type MaterialHostSubject,
  materialHostContract,
  type PreferenceStoreSubject,
  preferenceStoreContract,
  viewportContract,
} from "../src/testing.ts";

/** Runs one case and returns the labels of the comparisons that failed, or the error it threw. */
async function failuresOf<S>(contract: Contract<S>, name: string, subject: S): Promise<string[]> {
  const c = contract.cases.find((k) => k.name.startsWith(name));
  if (c === undefined) throw new Error(`no case ${name}`);
  const failed: string[] = [];
  const cleanups: (() => void | Promise<void>)[] = [];
  const ctx: CaseContext = {
    signal: new AbortController().signal,
    onCleanup: (fn) => {
      cleanups.push(fn);
    },
    equal: (actual, expected, label) => {
      if (!isDeepStrictEqual(actual, expected)) failed.push(label ?? "equal");
    },
  };
  try {
    await c.run(subject, ctx);
  } catch (error) {
    failed.push(`threw ${String(error)}`);
  }
  for (const fn of cleanups.toReversed()) await fn();
  return failed;
}

/** A host that never forgets a registration and applies every grant to every handle it ever saw. */
function leakyHost(): MaterialHostSubject {
  const all: { handle: MaterialHandle; material: Material }[] = [];
  let solid = false;
  const grantAll = (): void => {
    for (const r of all) r.handle.apply(solid ? "solid" : r.material);
  };
  return {
    host: {
      register(handle, material): Cancel {
        all.push({ handle, material });
        grantAll();
        return () => undefined;
      },
    },
    plainer() {
      solid = true;
      grantAll();
    },
    frostBudget: null,
  };
}

/** A host that applies once at register and never again. */
function silentHost(): MaterialHostSubject {
  return {
    host: {
      register(handle, material): Cancel {
        handle.apply(material);
        return () => undefined;
      },
    },
    plainer: () => undefined,
    frostBudget: null,
  };
}

/** A host with a frost budget of one that keeps frost for the lowest priority instead of the highest. */
function invertedHost(): MaterialHostSubject {
  const live: { handle: MaterialHandle; priority: number; granted?: Material }[] = [];
  const settle = (): void => {
    const lowest = Math.min(...live.map((r) => r.priority));
    for (const r of live) {
      const m: Material = r.priority === lowest ? "frost" : "hairline";
      if (r.granted !== m) {
        r.granted = m;
        r.handle.apply(m);
      }
    }
  };
  return {
    host: {
      register(handle, _material, priority): Cancel {
        const r = { handle, priority };
        live.push(r);
        settle();
        return () => {
          const at = live.indexOf(r);
          if (at !== -1) live.splice(at, 1);
          settle();
        };
      },
    },
    plainer: () => undefined,
    frostBudget: 1,
  };
}

describe("materialHostContract has teeth", () => {
  it.each([
    ["the fake, no budget", () => fakeMaterialHost(), null],
    ["the fake, budget 1", () => fakeMaterialHost({ frostBudget: 1 }), 1],
  ] as const)("passes %s on every case", async (_name, make, frostBudget) => {
    for (const c of materialHostContract.cases) {
      const host = make();
      const subject = { host, plainer: () => host.solid(true), frostBudget };
      expect([c.name, await failuresOf(materialHostContract, c.name, subject)]).toEqual([
        c.name,
        [],
      ]);
    }
  });

  it.each([
    [
      "a host that leaks cancelled registrations",
      leakyHost,
      "turning plainer",
      "applies after cancel",
    ],
    [
      "a host that leaks cancelled registrations",
      leakyHost,
      "a cancelled handle",
      "applies to the cancelled registration",
    ],
    [
      "a host that never applies again",
      silentHost,
      "turning plainer",
      "last material of each live handle",
    ],
    [
      "a host that inverts priorities",
      invertedHost,
      "past the frost budget",
      "lowest priority granted frost",
    ],
  ] as const)("fails %s on %s", async (_name, make, name, label) => {
    expect(await failuresOf(materialHostContract, name, make())).toContain(label);
  });
});

describe("viewportContract has teeth", () => {
  it("fails a source that delivers its first viewport again on change", async () => {
    const subscribers = new Set<(v: Viewport) => void>();
    const stale = {
      source: {
        subscribe(cb: (v: Viewport) => void): Cancel {
          subscribers.add(cb);
          cb(VIEWPORT_DEFAULT);
          return () => subscribers.delete(cb);
        },
      },
      change() {
        for (const cb of subscribers) cb(VIEWPORT_DEFAULT);
      },
    };
    expect(await failuresOf(viewportContract, "a change reaches", stale)).toEqual([
      "each subscriber saw a different viewport",
    ]);
    const source = fakeViewport();
    const good = { source, change: () => source.emit({ keyboard: 300 }) };
    expect(await failuresOf(viewportContract, "a change reaches", good)).toEqual([]);
  });
});

/** A store over a string slot that rejects on what it cannot parse or write. */
function brittleStore(): PreferenceStoreSubject {
  let slot: string | null = null;
  let failing = false;
  const store: PreferenceStore = {
    load: () => {
      if (failing) return Promise.reject(new Error("storage blocked"));
      return Promise.resolve(slot === null ? null : JSON.parse(slot));
    },
    save: (c) => {
      if (failing) return Promise.reject(new Error("quota"));
      slot = JSON.stringify(c);
      return Promise.resolve();
    },
  };
  return {
    store,
    corrupt: () => {
      slot = "{ not json";
    },
    failStorage: () => {
      failing = true;
    },
  };
}

describe("preferenceStoreContract has teeth", () => {
  it.each([
    ["unreadable stored data", ["load"]],
    ["failing storage", ["save rejected", "load"]],
  ])("fails a store that rejects on %s", async (name, labels) => {
    expect(await failuresOf(preferenceStoreContract, name, brittleStore())).toEqual(labels);
  });

  it("fails a store whose back-to-back saves land out of order", async () => {
    // Each save writes when its own asynchronous write finishes, and earlier writes finish later.
    let slot: ThemeChoice | null = null;
    let pending = 0;
    const store: PreferenceStore = {
      load: () => Promise.resolve(slot),
      save: (c) => {
        pending += 1;
        const delay = 40 - pending;
        return new Promise((resolve) =>
          setTimeout(() => {
            slot = c;
            pending -= 1;
            resolve();
          }, delay),
        );
      },
    };
    const subject = { store, corrupt: () => undefined, failStorage: () => undefined };
    expect(await failuresOf(preferenceStoreContract, "saves made back to back", subject)).toEqual([
      "loaded",
    ]);
  });

  it("passes the memory store on each", async () => {
    for (const name of ["unreadable stored data", "failing storage", "saves made back to back"]) {
      const store = memoryPreferenceStore();
      const subject = {
        store,
        corrupt: () => store.corrupt(),
        failStorage: () => store.fail(true),
      };
      expect(await failuresOf(preferenceStoreContract, name, subject)).toEqual([]);
    }
  });
});

describe("fontSourceContract has teeth", () => {
  it("fails, rather than passes, a source without links unless the case is skipped", async () => {
    const fonts = memoryFontSource();
    const subject = {
      source: { load: (faces: readonly FontFace[]) => fonts.load(faces) },
      faces: [{ family: "Sample Sans", fallback: ["sans-serif"] }],
      missing: { family: "Nowhere", fallback: ["serif"] },
    };
    expect(await failuresOf(fontSourceContract, "links are strings", subject)).toHaveLength(1);
  });
});
