import { fakeClock } from "@keel-kit/base/testing/clock";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { anchorRef } from "@keel-kit/ui-contracts";
import {
  describeFontSourceConformance,
  describeHighlighterConformance,
  describeMaterialHostConformance,
  describePreferenceSourceConformance,
  describeViewportConformance,
} from "@keel-kit/ui-contracts/testing";
import { fakePreferenceSource } from "@keel-kit/ui-contracts/testing/preference-source";
import { afterEach } from "vitest";
import { page } from "vitest/browser";
import {
  browserFonts,
  browserMaterials,
  browserPrefs,
  highlighter,
  viewportSource,
} from "../src/provider.tsx";

const nodes = new Map<string, HTMLElement>();
afterEach(() => {
  for (const n of nodes.values()) n.remove();
  nodes.clear();
});
describeHighlighterConformance(() => {
  const clock = fakeClock();
  return {
    clock,
    highlighter: highlighter(nodes, clock),
    anchor() {
      const id = String(nodes.size),
        el = document.createElement("button");
      document.body.append(el);
      nodes.set(id, el);
      return anchorRef(id);
    },
    detached: () => anchorRef("removed"),
    isHighlighted: (a) => nodes.get(a.id)?.dataset.state === "highlight",
  };
}, vitestApi);
describeMaterialHostConformance(() => {
  const prefs = fakePreferenceSource();
  return {
    host: browserMaterials(prefs),
    plainer: () => prefs.set({ reducedTransparency: true }),
    frostBudget: null,
  };
}, vitestApi);
describeFontSourceConformance(
  () => ({
    source: browserFonts,
    faces: [{ family: "system-ui", fallback: [] }],
    missing: { family: "Unknown face", fallback: [] },
  }),
  vitestApi,
);
async function change() {
  await page.viewport(innerWidth === 640 ? 720 : 640, innerHeight === 600 ? 580 : 600);
  await new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );
}
describeViewportConformance(() => ({ source: viewportSource, change }), vitestApi);
describePreferenceSourceConformance(
  () => ({
    source: browserPrefs((q) => matchMedia(q.includes("pointer") ? "(width: 640px)" : q)),
    change,
  }),
  vitestApi,
);
