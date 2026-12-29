// Type-level checks: tsc checks them in the typecheck, and each @ts-expect-error fails it if the error it
// expects disappears. Vitest runs the file for the few runtime lines.

import { defineIcons } from "@keel-kit/icons";
import type { PressKind } from "@keel-kit/motion";
import type { SheetDetent } from "@keel-kit/motion/layout";
import type { TextRole } from "@keel-kit/tokens";
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  type CONTRACTS,
  defineRegistry,
  type PrimitiveComponents,
  type PrimitiveId,
  type PrimitiveProps,
  type RECIPE_SCHEMAS,
  type RECIPE_VALUES,
  type RecipeParams,
  type RowProps,
  type Size,
  type SpeakerOf,
  type State,
  type StateRef,
  type Variant,
} from "../src/index.ts";
import { registry, type SampleRegistry } from "./support/registry.ts";

/** True when T is a closed literal union (or empty), false when it is widened to string. */
type Closed<T> = [T] extends [never] ? true : string extends T ? false : true;
type AllClosed<F extends Record<PrimitiveId, unknown>> = F[PrimitiveId] extends true ? true : false;

describe("closedness", () => {
  it("keeps every variant, size and state a literal union", () => {
    expectTypeOf<AllClosed<{ [P in PrimitiveId]: Closed<Variant<P>> }>>().toEqualTypeOf<true>();
    expectTypeOf<AllClosed<{ [P in PrimitiveId]: Closed<Size<P>> }>>().toEqualTypeOf<true>();
    expectTypeOf<AllClosed<{ [P in PrimitiveId]: Closed<State<P>> }>>().toEqualTypeOf<true>();
    expectTypeOf<Variant<"button">>().toEqualTypeOf<
      "primary" | "secondary" | "quiet" | "danger" | "danger-solid" | "link" | "tinted"
    >();
    expectTypeOf<Closed<string>>().toEqualTypeOf<false>();
  });

  it("keeps every recipe param a literal union", () => {
    type ParamsClosed = {
      [P in PrimitiveId]: {
        [K in keyof RecipeParams[P]]: Closed<RecipeParams[P][K]>;
      }[keyof RecipeParams[P]] extends true | undefined
        ? true
        : false;
    };
    expectTypeOf<AllClosed<ParamsClosed>>().toEqualTypeOf<true>();
    expectTypeOf<RecipeParams["chip"]>().toEqualTypeOf<{
      readonly shape: "pill" | "rounded" | "square";
      readonly selectedStyle: "fill" | "outline" | "ink";
    }>();
  });

  it("takes owned values from their owners", () => {
    expectTypeOf<Variant<"press">>().toEqualTypeOf<PressKind>();
    expectTypeOf<Variant<"text">>().toEqualTypeOf<TextRole>();
    expectTypeOf<Size<"sheet">>().toEqualTypeOf<"fit" | SheetDetent>();
    expectTypeOf<Variant<"row">>().toEqualTypeOf<never>();
  });
});

describe("totality", () => {
  it("covers exactly the primitive ids", () => {
    expectTypeOf<keyof typeof CONTRACTS>().toEqualTypeOf<PrimitiveId>();
    expectTypeOf<keyof typeof RECIPE_VALUES>().toEqualTypeOf<PrimitiveId>();
    expectTypeOf<keyof typeof RECIPE_SCHEMAS>().toEqualTypeOf<PrimitiveId>();
    expectTypeOf<keyof RecipeParams>().toEqualTypeOf<PrimitiveId>();
    expectTypeOf<keyof PrimitiveProps>().toEqualTypeOf<PrimitiveId>();
  });

  it("names one component per primitive", () => {
    type Names = keyof PrimitiveComponents;
    expectTypeOf<
      Extract<Names, "KeyValue" | "StatusMark" | "LiveRegion" | "FileDrop">
    >().toEqualTypeOf<"KeyValue" | "StatusMark" | "LiveRegion" | "FileDrop">();
    expectTypeOf<Extract<Names, "key-value">>().toEqualTypeOf<never>();
    type Count<U, N extends unknown[] = []> = [U] extends [never]
      ? N["length"]
      : Count<Exclude<U, LastOf<U>>, [...N, 0]>;
    type LastOf<U> = (U extends unknown ? (x: () => U) => void : never) extends (x: infer L) => void
      ? L extends () => infer R
        ? R
        : never
      : never;
    expectTypeOf<Count<Names>>().toEqualTypeOf<52>();
    expectTypeOf<Count<PrimitiveId>>().toEqualTypeOf<52>();
  });
});

/** The props of T typed as a bare string: never words, which are Labels. */
type StringKeys<T> = { [K in keyof T]-?: string extends NonNullable<T[K]> ? K : never }[keyof T];

describe("words are Labels", () => {
  it("types no shown prop as a bare string", () => {
    type Bare = {
      [P in Exclude<PrimitiveId, "field">]: StringKeys<PrimitiveProps<SampleRegistry, never>[P]>;
    };
    // Every bare string left is data that is never shown as words: an address, a value or a key.
    type Allowed = {
      [P in Exclude<PrimitiveId, "field">]: P extends "menu"
        ? "surface" | "value"
        : P extends "link"
          ? "href"
          : P extends "avatar" | "image" | "document-frame"
            ? "src"
            : P extends "page"
              ? "restoreKey"
              : P extends "search"
                ? "query" | "scope"
                : P extends "segmented" | "tabs" | "composer"
                  ? "value"
                  : P extends "code"
                    ? "language"
                    : never;
    };
    expectTypeOf<Bare>().toEqualTypeOf<Allowed>();
    expectTypeOf<
      StringKeys<Extract<PrimitiveProps["field"], { kind: "select" }>>
    >().toEqualTypeOf<"value">();
  });
});

describe("registry types", () => {
  it("closes the registry-driven axes", () => {
    expectTypeOf<RowProps<SampleRegistry>["kind"]>().toEqualTypeOf<"item" | "draft">();
    expectTypeOf<SpeakerOf<SampleRegistry>>().toEqualTypeOf<"person" | "assistant">();
    expectTypeOf<StateRef<SampleRegistry>>().toEqualTypeOf<{
      readonly domain: "job";
      readonly value: "queued" | "running" | "failed";
    }>();
    expectTypeOf<Parameters<NonNullable<RowProps<SampleRegistry>["onAction"]>>[0]>().toEqualTypeOf<
      "pin" | "archive" | "more" | "discard"
    >();
  });

  it("refuses an icon outside the set and an undeclared action at compile time", () => {
    const icons = defineIcons({});
    const ok = {
      label: { data: "Go" },
      tone: "accent",
      commit: "open",
      reversal: "retained",
    } as const;
    expect(() =>
      defineRegistry({
        icons,
        // @ts-expect-error "nope" is not an icon of the set
        actions: { go: { ...ok, icon: "nope" } },
        rowKinds: {},
        states: {},
        speakers: {},
      }),
    ).toThrow(/not in the icon set/);
    expect(() =>
      defineRegistry({
        icons,
        actions: { go: { ...ok, icon: "check" } },
        // @ts-expect-error "stay" is not a declared action
        rowKinds: { item: { leading: ["stay"], trailing: [] } },
        states: {},
        speakers: {},
      }),
    ).toThrow(/unknown action "stay"/);
    expectTypeOf(registry.speakers.person.align).toEqualTypeOf<"end">();
  });

  it("names the icon field alone when an icon is outside the set", () => {
    const icons = defineIcons({});
    expect(() =>
      defineRegistry({
        icons,
        actions: {
          go: {
            label: { data: "Go" },
            // @ts-expect-error only this field fails; label, tone, commit and reversal still check
            icon: "nope",
            tone: "accent",
            commit: "open",
            reversal: "retained",
          },
        },
        rowKinds: {},
        states: {},
        speakers: {},
      }),
    ).toThrow(/not in the icon set/);
  });

  it("refuses a toggle without an inverse label at compile time", () => {
    const icons = defineIcons({});
    expect(() =>
      defineRegistry({
        icons,
        actions: {
          // @ts-expect-error a toggle needs the label its other state shows
          star: {
            label: { data: "Star" },
            icon: "star",
            tone: "accent",
            commit: "toggle",
            reversal: "inverse",
          },
        },
        rowKinds: {},
        states: {},
        speakers: {},
      }),
    ).toThrow(/commits toggle without an inverseLabel/);
  });

  it("keeps the literal types of a table written in the call", () => {
    const inline = defineRegistry({
      icons: defineIcons({}),
      actions: {
        rename: {
          label: { data: "Rename" },
          icon: "edit",
          tone: "accent",
          commit: "open",
          reversal: "retained",
        },
      },
      rowKinds: { thread: { leading: ["rename"], trailing: [] } },
      states: {
        job: { done: { word: { data: "Done" }, code: "OK", tone: "info", activity: "none" } },
      },
      speakers: { person: { label: { data: "You" }, align: "end" } },
    });
    expectTypeOf(inline.rowKinds.thread.leading).toEqualTypeOf<readonly ["rename"]>();
    expectTypeOf(inline.actions.rename.icon).toEqualTypeOf<"edit">();
    expectTypeOf(inline.speakers.person.align).toEqualTypeOf<"end">();
    expectTypeOf<StateRef<typeof inline>["value"]>().toEqualTypeOf<"done">();
  });

  it("lets a row say which of its toggle actions are on", () => {
    expectTypeOf<RowProps<SampleRegistry>["toggled"]>().toEqualTypeOf<
      readonly "pin"[] | undefined
    >();
  });
});
