// The icon set contract against every set this package produces: the base set, a project set built
// with defineIcons, and the whole lucide set converted with ./lucide.
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { icons as lucideIcons } from "lucide";
import { defineIcons, type IconGlyph, type IconSet } from "../src/index.ts";
import { fromLucide } from "../src/lucide.ts";
import { describeIconSetConformance } from "../src/testing.ts";

describeIconSetConformance(() => defineIcons({}), vitestApi, { label: "base set" });

describeIconSetConformance(
  () =>
    defineIcons({
      branch: { grid: 24, shapes: [{ circle: [6, 6, 2] }, { d: "M6 8v10M18 8a6 6 0 0 1-6 6H8" }] },
      dot: { grid: 24, shapes: [{ circle: [12, 12, 3], fill: "current" }] },
    }),
  vitestApi,
  { label: "project set" },
);

describeIconSetConformance(
  (): IconSet<string> => {
    // lucide exports aliases as further names for the same node; each node is converted once.
    // Clock4 is a separate node drawn exactly like Clock, which the twin case reports.
    const seen = new Set<unknown>([lucideIcons.Clock4]);
    const glyphs: Record<string, IconGlyph> = {};
    for (const [name, node] of Object.entries(lucideIcons)) {
      if (seen.has(node)) continue;
      seen.add(node);
      glyphs[name] = fromLucide(node);
    }
    return { ids: Object.keys(glyphs), glyphs };
  },
  vitestApi,
  { label: "lucide set" },
);

// A probe line for a narrowed CI run; this pull request is closed without merging.
