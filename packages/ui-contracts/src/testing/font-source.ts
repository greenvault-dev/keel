// ui-contracts/testing/font-source (neutral): a FontSource that records what it was asked to load.

import type { FontFace } from "@keel-kit/tokens";
import type { FontSource } from "../seams.ts";

export interface MemoryFontSource extends FontSource {
  /** Every face loaded, in order, once each (by family). */
  readonly loaded: readonly FontFace[];
}

/** A FontSource that loads nothing and records each face; links names one file per family. */
export function memoryFontSource(): MemoryFontSource {
  const loaded: FontFace[] = [];
  return {
    loaded,
    load(faces) {
      for (const face of faces) {
        if (!loaded.some((f) => f.family === face.family)) loaded.push(face);
      }
      return Promise.resolve();
    },
    links: (faces) => faces.map((f) => `fonts/${encodeURIComponent(f.family)}.woff2`),
  };
}
