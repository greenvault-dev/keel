// The UI runtime seams: how a renderer reaches the platform. Each has a contract and a fake under ./testing;
// renderers ship the real ones. memoryScrollMemory is here rather than under ./testing because a renderer
// uses it as its default.

import type { Cancel } from "@keel-kit/base";
import { InvariantError } from "@keel-kit/result/invariant";
import { type FontFace, type Material, MODES, type Mode } from "@keel-kit/tokens";
import { z } from "zod";
import type { AnchorRef } from "./anchor.ts";
import type { PointerKind } from "./primitives.ts";

/** What the platform says about the person's settings. */
export interface Preferences {
  readonly scheme: Mode;
  readonly reducedMotion: boolean;
  readonly reducedTransparency: boolean;
  readonly increasedContrast: boolean;
  readonly pointer: PointerKind;
}

/** The platform's preferences, live. subscribe calls back on each change, never at once. */
export interface PreferenceSource {
  get(): Preferences;
  subscribe(cb: (p: Preferences) => void): Cancel;
}

/** The theme and mode a person picked. "system" follows Preferences.scheme. */
export interface ThemeChoice {
  readonly theme: string;
  readonly mode: Mode | "system";
}

/**
 * A ThemeChoice read from storage: a non-empty theme name and a mode of tokens' MODES or "system". Unknown
 * fields are dropped. A PreferenceStore parses what it loads with it and resolves null when it fails.
 */
export const themeChoiceSchema: z.ZodType<ThemeChoice> = z.object({
  theme: z.string().min(1),
  mode: z.enum([...MODES, "system"]),
});

/**
 * Where the person's ThemeChoice is kept. load resolves null when nothing (readable) is stored; neither rejects.
 * Saves made back to back without waiting end on the last one: a store that writes asynchronously queues them.
 */
export interface PreferenceStore {
  load(): Promise<ThemeChoice | null>;
  save(c: ThemeChoice): Promise<void>;
}

/** Distances from each edge, in px. */
export interface Insets {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

/** The visible viewport, in px: its height, the keyboard's height over it, the safe areas, the screen's corner radius. */
export interface Viewport {
  /** Pan of the visible frame relative to the layout viewport during editing. Defaults to zero. */
  readonly offsetTop?: number;
  readonly height: number;
  readonly keyboard: number;
  readonly safe: Insets;
  readonly corner: number;
}

/** The viewport, live. subscribe calls back at once with the current viewport, then on each change. */
export interface ViewportSource {
  subscribe(cb: (v: Viewport) => void): Cancel;
}

/**
 * A surface that asks a MaterialHost for a material: an id and the call the host draws it through. The host
 * calls `apply` at once on register and again whenever it grants something else.
 */
export interface MaterialHandle {
  /**
   * Unique among the live registrations of one host: two surfaces on screen at once (two open instances of one
   * sheet) need two ids. An id is free again once its registration is cancelled.
   */
  readonly id: string;
  apply(m: Material): void;
}

/**
 * Grants materials to surfaces, from plainest to richest solid, hairline, frost. A host may grant a plainer
 * material than asked and never a richer one: "solid" under reduced transparency or increased contrast; past its
 * frost budget, where a higher priority keeps frost, any plainer material (the fake grants "hairline", which keeps
 * the surface's edge). The Cancel unregisters; calling it twice is harmless.
 */
export interface MaterialHost {
  register(h: MaterialHandle, m: Material, priority: number): Cancel;
}

/**
 * Loads the font files of a theme's faces. load resolves once the faces are usable or have failed (the fallback
 * then shows) and never rejects. links, where the platform preloads, names the files to preload.
 */
export interface FontSource {
  load(faces: readonly FontFace[]): Promise<void>;
  links?(faces: readonly FontFace[]): readonly string[];
}

/** Scroll offsets by key (a Page's restoreKey). A non-finite offset is not stored. */
export interface ScrollMemory {
  get(key: string): number | undefined;
  set(key: string, offset: number): void;
}

/**
 * Points at an anchor: highlight sets its "highlight" state for ms, and a repeated highlight restarts that
 * time; scrollTo brings it into view. Neither throws on an anchor that is unknown or no longer drawn.
 */
export interface Highlighter {
  highlight(a: AnchorRef, ms: number): void;
  scrollTo(a: AnchorRef): void;
}

/**
 * How many keys memoryScrollMemory keeps by default. An estimate, not a measurement: a few hundred pages
 * visited in one session, a few kilobytes of offsets.
 */
export const SCROLL_MEMORY_LIMIT = 500;

/**
 * A ScrollMemory in memory: the default when no other is given, and the fake. It keeps the `limit` keys read or
 * written most recently (default SCROLL_MEMORY_LIMIT) and forgets the oldest, so per-entity keys (one Page per
 * conversation or record) never grow it without bound. A limit that is not a positive integer throws
 * InvariantError.
 */
export function memoryScrollMemory(o?: { readonly limit?: number }): ScrollMemory {
  const limit = o?.limit ?? SCROLL_MEMORY_LIMIT;
  if (!Number.isInteger(limit) || limit < 1)
    throw new InvariantError(`memoryScrollMemory: limit ${limit} is not a positive integer`);
  const offsets = new Map<string, number>();
  const touch = (key: string, offset: number): void => {
    offsets.delete(key);
    offsets.set(key, offset);
  };
  return {
    get(key) {
      const offset = offsets.get(key);
      if (offset !== undefined) touch(key, offset);
      return offset;
    },
    set(key, offset) {
      if (!Number.isFinite(offset)) return;
      touch(key, offset);
      if (offsets.size > limit) {
        const oldest = offsets.keys().next();
        if (oldest.done !== true) offsets.delete(oldest.value);
      }
    },
  };
}
