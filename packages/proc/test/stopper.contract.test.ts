import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { describe, expect, it } from "vitest";
import { createStopperRegistry } from "../src/index.ts";
import { fakeStopper } from "../src/testing/stopper.ts";
import { describeStopperConformance } from "../src/testing.ts";

describe("fakeStopper", () => {
  let n = 0;
  describeStopperConformance(() => {
    const stopper = fakeStopper();
    return {
      stopper,
      absentId: "never-started",
      start: () => {
        const id = `r${++n}`;
        stopper.start(id);
        return Promise.resolve(id);
      },
    };
  }, vitestApi);
});

describe("createStopperRegistry", () => {
  it("returns the stopper registered for a type", () => {
    const reg = createStopperRegistry(["sim", "runner"] as const);
    const s = fakeStopper();
    reg.register("sim", s);
    expect([reg.get("sim"), reg.get("runner")]).toEqual([s, undefined]);
  });

  it.each([
    [
      "an unknown type",
      (reg: ReturnType<typeof createStopperRegistry<string>>) =>
        reg.register("phone", fakeStopper()),
    ],
    [
      "a second registration",
      (reg: ReturnType<typeof createStopperRegistry<string>>) => {
        reg.register("sim", fakeStopper());
        reg.register("sim", fakeStopper());
      },
    ],
  ])("refuses %s", (_name, act) => {
    expect(() => act(createStopperRegistry<string>(["sim"]))).toThrow(/sim|phone/);
  });
});
