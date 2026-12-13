// Type-level checks for the harness types, the specimens and the Return table: tsc checks them in the
// typecheck, and each @ts-expect-error fails it if the error it expects disappears.

import { describe, expect, expectTypeOf, it } from "vitest";
import {
  COMPOSER_RETURN,
  type PrimitiveProps,
  type ReturnAction,
  type SheetProps,
  type State,
} from "../src/index.ts";
import {
  type AnySpecimen,
  type SampleRegistry,
  SPECIMENS,
  type Specimen,
} from "../src/specimens.ts";
import type {
  AccessibleNode,
  HarnessContext,
  RenderedSpecimen,
  RendererHarness,
} from "../src/testing/harness.ts";

describe("harness and specimen types", () => {
  it("types each specimen's props and state by its primitive", () => {
    expectTypeOf<Specimen<"row">["props"]["kind"]>().toEqualTypeOf<"item" | "draft" | "plain">();
    expectTypeOf<Specimen<"sheet">["state"]>().toEqualTypeOf<State<"sheet">>();
    const row = SPECIMENS.find((s): s is Specimen<"row"> => s.id === "row");
    expect(row?.props.title).toBeDefined();
    expectTypeOf<AnySpecimen["id"]>().toEqualTypeOf<keyof PrimitiveProps>();
  });

  it("types a harness over a registry", () => {
    type Render = RendererHarness<SampleRegistry>["render"];
    expectTypeOf<Parameters<Render>[2]>().toEqualTypeOf<HarnessContext>();
    expectTypeOf<ReturnType<Render>>().toEqualTypeOf<Promise<RenderedSpecimen>>();
    expectTypeOf<Parameters<RendererHarness<SampleRegistry>["renderStack"]>[0]>().toEqualTypeOf<
      readonly SheetProps[]
    >();
    expectTypeOf<AccessibleNode["children"][number]>().toEqualTypeOf<AccessibleNode>();
    expectTypeOf<RendererHarness<SampleRegistry>["platform"]>().toEqualTypeOf<"web" | "native">();
    // @ts-expect-error -- only web and native harnesses exist
    const other: Pick<RendererHarness<SampleRegistry>, "platform"> = { platform: "desktop" };
    expectTypeOf(other.platform).toEqualTypeOf<"web" | "native">();
  });

  it("closes every Return table cell", () => {
    expectTypeOf(COMPOSER_RETURN.idle.return.hardware.none.text).toEqualTypeOf<ReturnAction>();
    // @ts-expect-error -- no such send key
    expect(COMPOSER_RETURN.idle.enter).toBeUndefined();
  });
});
