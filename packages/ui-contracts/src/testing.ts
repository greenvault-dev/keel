// ui-contracts/testing (neutral): the contracts of the seven UI runtime seams and their describe functions.
// Every implementation, real or fake, passes the same cases.

import { jsonEqual } from "@keel-kit/base";
import type { FakeClock } from "@keel-kit/base/testing/clock";
import {
  type Contract,
  defineContract,
  type RunOptions,
  runContract,
  type TestApi,
} from "@keel-kit/contract-kit";
import { type FontFace, MATERIALS, type Material, MODES } from "@keel-kit/tokens";
import type { AnchorRef } from "./anchor.ts";
import { POINTER_KINDS } from "./primitives.ts";
import type {
  FontSource,
  Highlighter,
  MaterialHandle,
  MaterialHost,
  PreferenceSource,
  PreferenceStore,
  Preferences,
  ScrollMemory,
  ThemeChoice,
  Viewport,
  ViewportSource,
} from "./seams.ts";

type Make<S> = () => S | Promise<S>;

const finiteAtLeastZero = (n: unknown): boolean =>
  typeof n === "number" && Number.isFinite(n) && n >= 0;

function viewportProblems(v: Viewport): string[] {
  const problems: string[] = [];
  for (const key of ["height", "keyboard", "corner"] as const) {
    if (!finiteAtLeastZero(v[key])) problems.push(`${key} ${String(v[key])}`);
  }
  if (v.offsetTop !== undefined && !finiteAtLeastZero(v.offsetTop))
    problems.push("offsetTop " + String(v.offsetTop));
  for (const edge of ["top", "right", "bottom", "left"] as const) {
    if (!finiteAtLeastZero(v.safe[edge])) problems.push(`safe.${edge} ${String(v.safe[edge])}`);
  }
  return problems;
}

/** Whether a subscriber heard a viewport other than the one it got at subscribe. */
function moved(seen: readonly Viewport[]): boolean {
  return seen.length >= 2 && !jsonEqual(seen.at(-1), seen[0]);
}

function preferenceProblems(p: Preferences): string[] {
  const problems: string[] = [];
  if (!(MODES as readonly unknown[]).includes(p.scheme)) problems.push(`scheme ${p.scheme}`);
  if (!(POINTER_KINDS as readonly unknown[]).includes(p.pointer))
    problems.push(`pointer ${p.pointer}`);
  for (const key of ["reducedMotion", "reducedTransparency", "increasedContrast"] as const) {
    if (typeof p[key] !== "boolean") problems.push(`${key} ${String(p[key])}`);
  }
  return problems;
}

// ---------------------------------------------------------------------------------------------------------
// viewport

/** A ViewportSource under test, and a way to change the viewport it reports. */
export interface ViewportSubject {
  readonly source: ViewportSource;
  /** Changes the viewport (a fake emits; a real source is driven by its test). */
  change(): void | Promise<void>;
}

export const viewportContract: Contract<ViewportSubject> = defineContract<ViewportSubject>(
  "viewport",
  [
    {
      name: "subscribe calls back at once with a well-formed viewport",
      run(subject, ctx) {
        const seen: Viewport[] = [];
        const cancel = subject.source.subscribe((v) => seen.push(v));
        ctx.onCleanup(cancel);
        ctx.equal(seen.length, 1, "calls at once");
        const first = seen[0];
        ctx.equal(first === undefined ? ["none"] : viewportProblems(first), [], "problems");
      },
    },
    {
      name: "a change reaches every subscriber with the new viewport",
      async run(subject, ctx) {
        const a: Viewport[] = [];
        const b: Viewport[] = [];
        ctx.onCleanup(subject.source.subscribe((v) => a.push(v)));
        ctx.onCleanup(subject.source.subscribe((v) => b.push(v)));
        await subject.change();
        ctx.equal([moved(a), moved(b)], [true, true], "each subscriber saw a different viewport");
        const last = a.at(-1);
        ctx.equal(last === undefined ? ["none"] : viewportProblems(last), [], "problems");
      },
    },
    {
      name: "a cancelled subscriber hears nothing more, and cancelling twice is harmless",
      async run(subject, ctx) {
        let calls = 0;
        const cancel = subject.source.subscribe(() => (calls += 1));
        cancel();
        cancel();
        await subject.change();
        ctx.equal(calls, 1, "calls (the first, at subscribe)");
      },
    },
  ],
);

// ---------------------------------------------------------------------------------------------------------
// preference-source

/** A PreferenceSource under test, and a way to change one preference. */
export interface PreferenceSourceSubject {
  readonly source: PreferenceSource;
  /** Changes at least one preference. */
  change(): void | Promise<void>;
}

export const preferenceSourceContract: Contract<PreferenceSourceSubject> =
  defineContract<PreferenceSourceSubject>("preference-source", [
    {
      name: "get returns well-formed preferences",
      run(subject, ctx) {
        ctx.equal(preferenceProblems(subject.source.get()), [], "problems");
      },
    },
    {
      name: "subscribe never calls back at once",
      run(subject, ctx) {
        let calls = 0;
        ctx.onCleanup(subject.source.subscribe(() => (calls += 1)));
        ctx.equal(calls, 0, "calls");
      },
    },
    {
      name: "a change reaches every subscriber with what get now returns",
      async run(subject, ctx) {
        const before = subject.source.get();
        const seen: Preferences[] = [];
        let other = 0;
        ctx.onCleanup(subject.source.subscribe((p) => seen.push(p)));
        ctx.onCleanup(subject.source.subscribe(() => (other += 1)));
        await subject.change();
        const after = subject.source.get();
        ctx.equal(jsonEqual(after, before), false, "get changed");
        ctx.equal(seen.at(-1), after, "last preferences delivered");
        ctx.equal(other > 0, true, "the second subscriber heard it");
      },
    },
    {
      name: "a cancelled subscriber hears nothing more, and cancelling twice is harmless",
      async run(subject, ctx) {
        let calls = 0;
        const cancel = subject.source.subscribe(() => (calls += 1));
        cancel();
        cancel();
        await subject.change();
        ctx.equal(calls, 0, "calls");
      },
    },
  ]);

// ---------------------------------------------------------------------------------------------------------
// preference-store

/**
 * An empty PreferenceStore under test, a way to put unreadable data where it reads from, and a way to make its
 * storage fail from then on (quota, blocked or private storage: every read and write throws underneath).
 */
export interface PreferenceStoreSubject {
  readonly store: PreferenceStore;
  corrupt(): void | Promise<void>;
  failStorage(): void | Promise<void>;
}

/** Whether a promise rejected, and what it resolved to. */
async function settled<T>(p: () => Promise<T>): Promise<{ rejected: boolean; value?: T }> {
  try {
    return { rejected: false, value: await p() };
  } catch {
    return { rejected: true };
  }
}

export const preferenceStoreContract: Contract<PreferenceStoreSubject> =
  defineContract<PreferenceStoreSubject>("preference-store", [
    {
      name: "an empty store loads null",
      async run(subject, ctx) {
        ctx.equal(await subject.store.load(), null, "loaded");
      },
    },
    {
      name: "a saved choice loads back, and a later save replaces it",
      async run(subject, ctx) {
        await subject.store.save({ theme: "rounded", mode: "dark" });
        ctx.equal(await subject.store.load(), { theme: "rounded", mode: "dark" }, "first");
        await subject.store.save({ theme: "ledger", mode: "system" });
        ctx.equal(await subject.store.load(), { theme: "ledger", mode: "system" }, "second");
      },
    },
    {
      name: "saves made back to back without waiting end on the last one",
      async run(subject, ctx) {
        const choices: ThemeChoice[] = Array.from({ length: 20 }, (_, i) => ({
          theme: `theme-${i}`,
          mode: i % 2 === 0 ? "light" : "dark",
        }));
        await Promise.all(choices.map((c) => subject.store.save(c)));
        ctx.equal(await subject.store.load(), choices.at(-1), "loaded");
      },
    },
    {
      name: "unreadable stored data loads null rather than rejecting",
      async run(subject, ctx) {
        await subject.corrupt();
        ctx.equal(
          await settled(() => subject.store.load()),
          { rejected: false, value: null },
          "load",
        );
      },
    },
    {
      name: "failing storage neither rejects a save nor a load, which loads null",
      async run(subject, ctx) {
        await subject.store.save({ theme: "rounded", mode: "dark" });
        await subject.failStorage();
        const saved = await settled(() => subject.store.save({ theme: "ledger", mode: "light" }));
        ctx.equal(saved.rejected, false, "save rejected");
        ctx.equal(
          await settled(() => subject.store.load()),
          { rejected: false, value: null },
          "load",
        );
      },
    },
  ]);

// ---------------------------------------------------------------------------------------------------------
// material-host

const RICHNESS: Readonly<Record<Material, number>> = { solid: 0, hairline: 1, frost: 2 };

function recordingHandle(id: string): MaterialHandle & { readonly applied: Material[] } {
  const applied: Material[] = [];
  return {
    id,
    applied,
    apply(m) {
      applied.push(m);
    },
  };
}

/**
 * A MaterialHost under test, a way to make it turn plainer (reduced transparency or increased contrast turned
 * on), and how many surfaces it grants frost at once: a number, or null when it has no frost budget.
 */
export interface MaterialHostSubject {
  readonly host: MaterialHost;
  plainer(): void | Promise<void>;
  readonly frostBudget: number | null;
}

export const materialHostContract: Contract<MaterialHostSubject> =
  defineContract<MaterialHostSubject>("material-host", [
    {
      name: "register applies a material at once, never richer than asked",
      run({ host }, ctx) {
        for (const asked of MATERIALS) {
          const handle = recordingHandle(`surface-${asked}`);
          ctx.onCleanup(host.register(handle, asked, 1));
          const granted = handle.applied.at(-1);
          ctx.equal(
            granted !== undefined && RICHNESS[granted] <= RICHNESS[asked],
            true,
            `${asked} granted ${String(granted)}`,
          );
        }
      },
    },
    {
      name: "solid is granted as asked",
      run({ host }, ctx) {
        const handle = recordingHandle("plain");
        ctx.onCleanup(host.register(handle, "solid", 0));
        ctx.equal(handle.applied, ["solid"], "applied");
      },
    },
    {
      name: "turning plainer applies solid to every live handle and nothing to a cancelled one",
      async run(subject, ctx) {
        const live = MATERIALS.map((m) => recordingHandle(`live-${m}`));
        for (const [i, handle] of live.entries()) {
          const asked = MATERIALS[i] ?? "solid";
          ctx.onCleanup(subject.host.register(handle, asked, i));
        }
        const gone = recordingHandle("gone");
        subject.host.register(gone, "frost", 9)();
        const goneCalls = gone.applied.length;
        await subject.plainer();
        ctx.equal(
          live.map((h) => h.applied.at(-1)),
          live.map(() => "solid"),
          "last material of each live handle",
        );
        ctx.equal(gone.applied.length, goneCalls, "applies after cancel");
      },
    },
    {
      name: "a cancelled handle hears nothing more, cancelling twice is harmless, and it can register again",
      async run(subject, ctx) {
        const a = recordingHandle("a");
        const cancelA = subject.host.register(a, "frost", 1);
        cancelA();
        cancelA();
        const after = a.applied.length;
        const b = recordingHandle("b");
        ctx.onCleanup(subject.host.register(b, "frost", 2));
        ctx.onCleanup(subject.host.register(recordingHandle("c"), "hairline", 3));
        const again = recordingHandle("a");
        ctx.onCleanup(subject.host.register(again, "frost", 1));
        const first = again.applied[0];
        ctx.equal(
          again.applied.length === 1 && first !== undefined && RICHNESS[first] <= RICHNESS.frost,
          true,
          `registered again, applied ${JSON.stringify(again.applied)}`,
        );
        await subject.plainer();
        ctx.equal(a.applied.length, after, "applies to the cancelled registration");
        ctx.equal(again.applied.at(-1), "solid", "the new registration hears the change");
      },
    },
    {
      name: "past the frost budget the lowest priority falls back first, and gets frost when one leaves",
      run(subject, ctx) {
        const { host, frostBudget } = subject;
        const count = (frostBudget ?? 2) + 1;
        // Priorities 1..count, registered with the lowest in the middle, so neither order nor recency decides.
        const higher = Array.from({ length: count - 1 }, (_, i) => i + 2);
        const half = Math.floor(higher.length / 2);
        const order = [...higher.slice(0, half), 1, ...higher.slice(half)];
        const handles = new Map<number, ReturnType<typeof recordingHandle>>();
        const cancels = new Map<number, () => void>();
        for (const priority of order) {
          const handle = recordingHandle(`p${priority}`);
          handles.set(priority, handle);
          const cancel = host.register(handle, "frost", priority);
          cancels.set(priority, cancel);
          ctx.onCleanup(cancel);
        }
        const last = (p: number): Material | undefined => handles.get(p)?.applied.at(-1);
        if (frostBudget === null) {
          const all = [...handles.keys()].map(last);
          ctx.equal(new Set(all).size, 1, `no budget: one material for all, got ${all.join(", ")}`);
          return;
        }
        const lowest = last(1);
        ctx.equal(
          lowest !== undefined && RICHNESS[lowest] < RICHNESS.frost,
          true,
          `lowest priority granted ${String(lowest)}`,
        );
        const others = [...handles.keys()].filter((p) => p !== 1).map(last);
        ctx.equal(
          others,
          others.map(() => "frost"),
          "higher priorities",
        );
        cancels.get(count)?.();
        ctx.equal(last(1), "frost", "the waiting surface after one leaves");
      },
    },
  ]);

// ---------------------------------------------------------------------------------------------------------
// font-source

/** A FontSource under test, faces it can load, and a face it has no file for. */
export interface FontSourceSubject {
  readonly source: FontSource;
  readonly faces: readonly FontFace[];
  readonly missing: FontFace;
}

export const fontSourceContract: Contract<FontSourceSubject> = defineContract<FontSourceSubject>(
  "font-source",
  [
    {
      name: "load resolves, also for nothing and again for the same faces",
      async run(subject, ctx) {
        let rejected = false;
        try {
          await subject.source.load([]);
          await subject.source.load(subject.faces);
          await subject.source.load(subject.faces);
        } catch {
          rejected = true;
        }
        ctx.equal(rejected, false, "rejected");
      },
    },
    {
      name: "a face without a file resolves",
      async run(subject, ctx) {
        let rejected = false;
        try {
          await subject.source.load([subject.missing]);
        } catch {
          rejected = true;
        }
        ctx.equal(rejected, false, "rejected");
      },
    },
    {
      name: "links are strings, none for no faces, the same for the same faces",
      run(subject, ctx) {
        if (subject.source.links === undefined) {
          ctx.equal(
            "no links",
            "links",
            "this source has no links: skip this case with a reason in RunOptions.skip",
          );
          return;
        }
        const once = subject.source.links(subject.faces);
        ctx.equal(
          once.every((l) => typeof l === "string" && l !== ""),
          true,
          "non-empty strings",
        );
        ctx.equal(subject.source.links([]), [], "no faces");
        ctx.equal(subject.source.links(subject.faces), once, "repeat");
      },
    },
  ],
);

// ---------------------------------------------------------------------------------------------------------
// scroll-memory

export const scrollMemoryContract: Contract<ScrollMemory> = defineContract<ScrollMemory>(
  "scroll-memory",
  [
    {
      name: "an unknown key reads undefined",
      run(memory, ctx) {
        ctx.equal(memory.get("never-set"), undefined, "offset");
      },
    },
    {
      name: "a set offset reads back, a later set replaces it, and keys are independent",
      run(memory, ctx) {
        memory.set("a", 120);
        memory.set("b", 0);
        memory.set("a", 480.5);
        ctx.equal([memory.get("a"), memory.get("b")], [480.5, 0], "offsets");
      },
    },
    {
      name: "a non-finite offset is not stored",
      run(memory, ctx) {
        memory.set("c", 64);
        memory.set("c", Number.NaN);
        memory.set("c", Number.POSITIVE_INFINITY);
        ctx.equal(memory.get("c"), 64, "offset");
      },
    },
  ],
);

// ---------------------------------------------------------------------------------------------------------
// highlighter

/**
 * A Highlighter under test on a fake clock: anchors it draws, one it does not (detached or unknown), and a
 * way to read whether an anchor shows its "highlight" state.
 */
export interface HighlighterSubject {
  readonly highlighter: Highlighter;
  readonly clock: FakeClock;
  anchor(): AnchorRef;
  detached(): AnchorRef;
  isHighlighted(a: AnchorRef): boolean;
}

export const highlighterContract: Contract<HighlighterSubject> = defineContract<HighlighterSubject>(
  "highlighter",
  [
    {
      name: "a highlight shows for its time on the clock, then ends",
      async run(s, ctx) {
        const a = s.anchor();
        s.highlighter.highlight(a, 1000);
        ctx.equal(s.isHighlighted(a), true, "at once");
        await s.clock.advance(999);
        ctx.equal(s.isHighlighted(a), true, "just before its time");
        await s.clock.advance(1);
        ctx.equal(s.isHighlighted(a), false, "after its time");
      },
    },
    {
      name: "a repeated highlight restarts the time rather than stacking",
      async run(s, ctx) {
        const a = s.anchor();
        s.highlighter.highlight(a, 1000);
        await s.clock.advance(600);
        s.highlighter.highlight(a, 1000);
        await s.clock.advance(600);
        ctx.equal(s.isHighlighted(a), true, "600 ms after the repeat");
        await s.clock.advance(400);
        ctx.equal(s.isHighlighted(a), false, "1000 ms after the repeat");
      },
    },
    {
      name: "highlights of two anchors are independent",
      async run(s, ctx) {
        const a = s.anchor();
        const b = s.anchor();
        s.highlighter.highlight(a, 500);
        s.highlighter.highlight(b, 1500);
        await s.clock.advance(1000);
        ctx.equal([s.isHighlighted(a), s.isHighlighted(b)], [false, true], "a ended, b shows");
      },
    },
    {
      name: "highlight and scrollTo never throw on a detached or unknown anchor",
      async run(s, ctx) {
        const thrown: string[] = [];
        const gone = s.detached();
        const calls = [
          ["highlight", () => s.highlighter.highlight(gone, 1000)],
          ["scrollTo", () => s.highlighter.scrollTo(gone)],
        ] as const;
        for (const [name, call] of calls) {
          try {
            call();
          } catch {
            thrown.push(name);
          }
        }
        await s.clock.advance(1000);
        ctx.equal(thrown, [], "calls that threw");
      },
    },
    {
      name: "scrollTo an anchor it draws does not throw",
      run(s, ctx) {
        let threw = false;
        try {
          s.highlighter.scrollTo(s.anchor());
        } catch {
          threw = true;
        }
        ctx.equal(threw, false, "threw");
      },
    },
  ],
);

// ---------------------------------------------------------------------------------------------------------
// describe functions

export const describeViewportConformance = (
  make: Make<ViewportSubject>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(viewportContract, make, api, o);

export const describePreferenceSourceConformance = (
  make: Make<PreferenceSourceSubject>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(preferenceSourceContract, make, api, o);

export const describePreferenceStoreConformance = (
  make: Make<PreferenceStoreSubject>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(preferenceStoreContract, make, api, o);

export const describeMaterialHostConformance = (
  make: Make<MaterialHostSubject>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(materialHostContract, make, api, o);

export const describeFontSourceConformance = (
  make: Make<FontSourceSubject>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(fontSourceContract, make, api, o);

export const describeScrollMemoryConformance = (
  make: Make<ScrollMemory>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(scrollMemoryContract, make, api, o);

export const describeHighlighterConformance = (
  make: Make<HighlighterSubject>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(highlighterContract, make, api, o);
