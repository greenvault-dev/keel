import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { createFormatter } from "@keel-kit/copy";
import { compareSnapshot, snapshotFlags } from "@keel-kit/guards/snapshot";
import { harnessThemes } from "@keel-kit/theme/fixtures";
import { describeThemeConformance } from "@keel-kit/theme/testing";
import { SAMPLE_REGISTRY } from "@keel-kit/ui-contracts/specimens";
import { expect, it } from "vitest";
import {
  createHarnessFakes,
  describeRendererConformance,
  type RendererHarness,
} from "../src/index.ts";

const themes = harnessThemes.themes;
describeThemeConformance(
  () => ({
    themes,
    snapshot(name, value) {
      const digest = createHash("sha256").update(value).digest("hex");
      const result = compareSnapshot({
        actual: digest,
        path: fileURLToPath(new URL("snapshots/" + name + ".snap", import.meta.url)),
        ...snapshotFlags(process.env),
      });
      expect(result.ok ? "ok" : result.error.message).toBe("ok");
    },
  }),
  vitestApi,
);
function reference(): RendererHarness<typeof SAMPLE_REGISTRY> {
  return {
    platform: "native",
    async render(id, props) {
      if (id !== "text" || !("text" in props)) throw new Error("Text only");
      const name = "data" in props.text ? props.text.data : "";
      return {
        a11y: () => ({ name, role: null, states: [], children: [], actions: [] }),
        attributes: () => ({ "data-state": "rest" }),
        box: () => ({ h: 16, w: 120 }),
        events: () => [],
        focused: () => null,
        async drive(state) {
          expect(state).toBe("rest");
        },
        async key() {},
        async outside() {},
        async pointer() {},
        async press() {},
        unmount() {},
      };
    },
    async renderStack() {
      throw new Error("Text only");
    },
  };
}
describeRendererConformance(reference, vitestApi, {
  themes,
  registry: SAMPLE_REGISTRY,
  only: ["text"],
  formatter: createFormatter("en", createHarnessFakes().clock),
});
it("isolates time and scroll between specimens", async () => {
  const a = createHarnessFakes(),
    b = createHarnessFakes();
  a.scrollMemory.set("page", 100);
  await a.clock.advance(500);
  expect(b.scrollMemory.get("page")).toBeUndefined();
  expect(a.clock.now() - b.clock.now()).toBe(500);
});
