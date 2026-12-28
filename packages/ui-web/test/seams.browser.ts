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
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import {
  browserFonts,
  browserMaterials,
  browserPrefs,
  fixedBottom,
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

it("reports keyboard height independently of a visual viewport reveal pan", () => {
  const visual = Object.assign(new EventTarget(), { height: innerHeight, offsetTop: 0, scale: 1 });
  vi.stubGlobal("visualViewport", visual);
  const field = document.createElement("textarea");
  document.body.append(field);
  let keyboard = 0,
    top = 0,
    bottom = 0,
    calls = 0;
  const cancel = viewportSource.subscribe((v) => {
    calls++;
    keyboard = v.keyboard;
    top = v.offsetTop ?? 0;
    bottom = fixedBottom(v, v.keyboard);
  });
  try {
    field.focus();
    field.blur();
    expect(calls).toBe(1);
    field.focus();
    visual.height = innerHeight / 2;
    visual.dispatchEvent(new Event("resize"));
    expect([keyboard, top, bottom]).toEqual([visual.height, 0, visual.height]);
    visual.offsetTop = visual.height;
    visual.dispatchEvent(new Event("scroll"));
    expect([keyboard, top, bottom]).toEqual([visual.height, visual.height, 0]);
    field.blur();
    expect([keyboard, top, bottom]).toEqual([0, visual.height, 0]);
    visual.offsetTop = 0;
    visual.dispatchEvent(new Event("scroll"));
    expect([keyboard, top, bottom]).toEqual([0, 0, 0]);
    visual.offsetTop = visual.height;
    visual.dispatchEvent(new Event("scroll"));
    expect(top).toBe(0);
    field.focus();
    visual.scale = 2;
    visual.dispatchEvent(new Event("resize"));
    expect([keyboard, top, bottom]).toEqual([0, 0, 0]);
    visual.scale = 1;
    field.blur();
    expect([keyboard, top, bottom]).toEqual([0, 0, 0]);
  } finally {
    cancel();
    field.remove();
    vi.unstubAllGlobals();
  }
});
