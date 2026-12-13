import { fakeClock } from "@keel-kit/base/testing/clock";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import type { FontFace } from "@keel-kit/tokens";
import { anchorRef, memoryScrollMemory } from "../src/index.ts";
import { memoryFontSource } from "../src/testing/font-source.ts";
import { recordingHighlighter } from "../src/testing/highlighter.ts";
import { fakeMaterialHost } from "../src/testing/material-host.ts";
import { fakePreferenceSource } from "../src/testing/preference-source.ts";
import { memoryPreferenceStore } from "../src/testing/preference-store.ts";
import { memoryScrollMemory as testingScrollMemory } from "../src/testing/scroll-memory.ts";
import { fakeViewport } from "../src/testing/viewport.ts";
import {
  describeFontSourceConformance,
  describeHighlighterConformance,
  describeMaterialHostConformance,
  describePreferenceSourceConformance,
  describePreferenceStoreConformance,
  describeScrollMemoryConformance,
  describeViewportConformance,
} from "../src/testing.ts";

describeViewportConformance(
  () => {
    const source = fakeViewport();
    return { source, change: () => source.emit({ keyboard: 336 }) };
  },
  vitestApi,
  { label: "fakeViewport" },
);

describePreferenceSourceConformance(
  () => {
    const source = fakePreferenceSource();
    return { source, change: () => source.set({ scheme: "dark" }) };
  },
  vitestApi,
  { label: "fakePreferenceSource" },
);

describePreferenceStoreConformance(
  () => {
    const store = memoryPreferenceStore();
    return { store, corrupt: () => store.corrupt(), failStorage: () => store.fail(true) };
  },
  vitestApi,
  { label: "memoryPreferenceStore" },
);

describeMaterialHostConformance(
  () => {
    const host = fakeMaterialHost();
    return { host, plainer: () => host.solid(true), frostBudget: null };
  },
  vitestApi,
  { label: "fakeMaterialHost" },
);

describeMaterialHostConformance(
  () => {
    const host = fakeMaterialHost({ frostBudget: 2 });
    return { host, plainer: () => host.solid(true), frostBudget: 2 };
  },
  vitestApi,
  { label: "fakeMaterialHost, frost budget 2" },
);

describeMaterialHostConformance(
  () => {
    const host = fakeMaterialHost();
    host.solid(true);
    return { host, plainer: () => host.solid(true), frostBudget: null };
  },
  vitestApi,
  { label: "fakeMaterialHost, solid only" },
);

describeFontSourceConformance(
  () => ({
    source: memoryFontSource(),
    faces: [{ family: "Sample Sans", fallback: ["system-ui", "sans-serif"] }],
    missing: { family: "Nowhere", fallback: ["serif"] },
  }),
  vitestApi,
  { label: "memoryFontSource" },
);

describeFontSourceConformance(
  () => {
    const fonts = memoryFontSource();
    return {
      source: { load: (faces: readonly FontFace[]) => fonts.load(faces) },
      faces: [{ family: "Sample Sans", fallback: ["sans-serif"] }],
      missing: { family: "Nowhere", fallback: ["serif"] },
    };
  },
  vitestApi,
  {
    label: "a source without links",
    skip: [
      {
        case: "links are strings, none for no faces, the same for the same faces",
        reason: "a platform that does not preload has no links",
      },
    ],
  },
);

describeScrollMemoryConformance(() => memoryScrollMemory(), vitestApi, {
  label: "memoryScrollMemory",
});
describeScrollMemoryConformance(() => testingScrollMemory(), vitestApi, {
  label: "memoryScrollMemory from ./testing/scroll-memory",
});

describeHighlighterConformance(
  () => {
    const clock = fakeClock({ now: 1000 });
    const highlighter = recordingHighlighter({ clock });
    let next = 0;
    return {
      highlighter,
      clock,
      anchor: () => anchorRef(`anchor-${(next += 1)}`),
      detached: () => anchorRef("never-drawn"),
      isHighlighted: (a) => highlighter.highlighted().some((h) => h.id === a.id),
    };
  },
  vitestApi,
  { label: "recordingHighlighter" },
);
