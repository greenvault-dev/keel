import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { createLifecycle } from "../src/index.ts";
import {
  describeLifecycleConformance,
  describeProcessConformance,
  fakeProcessHarness,
} from "../src/testing.ts";
import { childProcessHarness } from "./process-harness.ts";

describeLifecycleConformance(() => createLifecycle, vitestApi, { label: "createLifecycle" });

describeProcessConformance(() => fakeProcessHarness, vitestApi, { label: "fakeProcess" });

// A child Node process per case: spawning and loading the surface takes most of the time.
describeProcessConformance(() => childProcessHarness, vitestApi, {
  label: "processSurface",
  timeoutMs: 10_000,
});
