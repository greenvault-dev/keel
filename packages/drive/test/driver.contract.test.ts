import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { describeDriverConformance } from "../src/testing.ts";
import { fakeSubject } from "./support/screens.ts";

describeDriverConformance(() => fakeSubject(), vitestApi, { label: "FakeDriver web, every verb" });

describeDriverConformance(
  () =>
    fakeSubject({
      kind: "ios-sim",
      capabilities: ["open", "tap", "type", "wait", "shot", "tree", "eval"],
    }),
  vitestApi,
  { label: "FakeDriver ios-sim, both units" },
);

describeDriverConformance(
  () => fakeSubject({ kind: "android", capabilities: ["open", "key", "wait", "shot", "logs"] }),
  vitestApi,
  { label: "FakeDriver android, five verbs" },
);

describeDriverConformance(() => fakeSubject({ kind: "ios-device", capabilities: [] }), vitestApi, {
  label: "FakeDriver ios-device, no verbs",
});
