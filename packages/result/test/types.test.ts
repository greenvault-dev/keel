// Type-level checks of the public API. tsc checks them in the typecheck; each @ts-expect-error fails
// the typecheck if the error it expects disappears. Vitest runs the file for the runtime lines.
import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";
import {
  assertNever,
  defineFailures,
  type Err,
  type FailureBase,
  type FailureOf,
  type Failures,
  InvariantError,
  type Ok,
  type Result,
} from "../src/index.ts";

// The one declaration form: constant plural, type singular, the payload types in the annotation.
export const SnapshotFailures: Failures<{
  drift: { path: string; diff: string };
  missing: { path: string };
  update_in_ci: { path: string };
  aborted: {};
  rate_limited: { retryAfterSeconds?: number };
}> = defineFailures({
  drift: z.object({ path: z.string(), diff: z.string() }),
  missing: z.object({ path: z.string() }),
  update_in_ci: z.object({ path: z.string() }),
  aborted: z.object({}),
  rate_limited: z.object({ retryAfterSeconds: z.number().exactOptional() }),
});
export type SnapshotFailure = FailureOf<typeof SnapshotFailures>;

describe("make", () => {
  it("requires exactly the payload of the kind", () => {
    const f = SnapshotFailures.make("drift", "changed", { path: "a", diff: "-x+y" });
    expectTypeOf(f).toEqualTypeOf<{
      readonly kind: "drift";
      readonly message: string;
      readonly cause?: unknown;
      readonly path: string;
      readonly diff: string;
    }>();
    // make does not validate payload fields at run time, so these calls only exercise the types.
    // @ts-expect-error a required payload field is missing
    SnapshotFailures.make("drift", "changed", { path: "a" });
    // @ts-expect-error a field of another kind is excess
    SnapshotFailures.make("missing", "gone", { path: "a", diff: "x" });
    // @ts-expect-error data is required when the payload has a required field
    SnapshotFailures.make("missing", "gone");
    // An undeclared kind is also refused at run time.
    // @ts-expect-error an unknown kind
    expect(() => SnapshotFailures.make("nope", "x", {})).toThrow(InvariantError);
  });

  it("takes no data for an empty or all-optional payload; the cause comes last", () => {
    expect(SnapshotFailures.make("aborted", "stopped")).toEqual({
      kind: "aborted",
      message: "stopped",
    });
    expect(SnapshotFailures.make("rate_limited", "slow")).toEqual({
      kind: "rate_limited",
      message: "slow",
    });
    const cause = new Error("cause");
    expect(SnapshotFailures.make("aborted", "stopped", {}, cause).cause).toBe(cause);
  });
});

describe("FailureOf", () => {
  it("is a union on kind that narrows in a switch closed by assertNever", () => {
    expectTypeOf<SnapshotFailure["kind"]>().toEqualTypeOf<
      "drift" | "missing" | "update_in_ci" | "aborted" | "rate_limited"
    >();
    expectTypeOf<SnapshotFailure>().toExtend<FailureBase>();
    const show = (f: SnapshotFailure): string => {
      switch (f.kind) {
        case "drift":
          return `${f.path}:${f.diff}`;
        case "missing":
        case "update_in_ci":
          return f.path;
        case "aborted":
          return "aborted";
        case "rate_limited":
          return String(f.retryAfterSeconds ?? 0);
        default:
          return assertNever(f, "SnapshotFailure");
      }
    };
    expect(show(SnapshotFailures.make("missing", "m", { path: "p" }))).toBe("p");
    // Reached at run time only through a value the types did not foresee.
    expect(() => Reflect.apply(assertNever, undefined, [{ kind: "other" }])).toThrow(
      InvariantError,
    );
  });
});

describe("the annotation", () => {
  it("is checked against the schemas in both directions", () => {
    // @ts-expect-error a field type differs from the schema
    const fieldType: Failures<{ busy: { queued: string } }> = defineFailures({
      busy: z.object({ queued: z.number() }),
    });
    // @ts-expect-error the schemas declare a kind the annotation lacks
    const extraKind: Failures<{ busy: { queued: number } }> = defineFailures({
      busy: z.object({ queued: z.number() }),
      extra: z.object({}),
    });
    // @ts-expect-error the annotation declares a kind the schemas lack
    const missingKind: Failures<{ busy: { queued: number }; extra: {} }> = defineFailures({
      busy: z.object({ queued: z.number() }),
    });
    // @ts-expect-error a schema field the annotation lacks
    const missingField: Failures<{ r: {} }> = defineFailures({ r: z.object({ a: z.string() }) });
    // @ts-expect-error .optional() admits undefined, which an exact optional field does not
    const looseOptional: Failures<{ r: { retryAfterMs?: number } }> = defineFailures({
      r: z.object({ retryAfterMs: z.number().optional() }),
    });
    expect([fieldType, extraKind, missingKind, missingField, looseOptional]).toHaveLength(5);
  });

  it("rejects a reserved payload key at the call", () => {
    expect(() =>
      // @ts-expect-error cause is a reserved payload key
      defineFailures({ x: z.object({ cause: z.string() }) }),
    ).toThrow(InvariantError);
  });
});

// Exported so the aliases count as used; each must stay a compile error.
// @ts-expect-error Result needs both type arguments
export type MissingFailureType = Result<number>;
// @ts-expect-error E must be a failure (kind and message), not an inline { kind }
export type InlineKind = Result<number, { kind: "x" }>;

describe("Result", () => {
  it("is Ok or Err of the named failure set", () => {
    expectTypeOf<Result<number, SnapshotFailure>>().toEqualTypeOf<
      Ok<number> | Err<SnapshotFailure>
    >();
  });
});
