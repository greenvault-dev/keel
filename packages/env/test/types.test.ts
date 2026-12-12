// Type-level checks, verified by the typecheck: each Equal must be true, and each @ts-expect-error must
// still find an error.
import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";
import {
  defineEnv,
  type EnvContract,
  type EnvShape,
  envGroup,
  envOneOf,
  envVar,
  type InferEnv,
  type Secret,
  type VarMeta,
} from "../src/index.ts";
import { appEnv } from "./fixtures/app-env.ts";

type ShapeOf<C> = C extends EnvContract<infer S> ? S : never;
type Values = InferEnv<ShapeOf<typeof appEnv>>;

describe("InferEnv", () => {
  it("types plain, defaulted, mode-dependent and secret variables", () => {
    expectTypeOf<Values["PORT"]>().toEqualTypeOf<number>();
    expectTypeOf<Values["ORIGIN"]>().toEqualTypeOf<string | undefined>();
    expectTypeOf<Values["DATABASE_URL"]>().toEqualTypeOf<Secret>();
    expectTypeOf<Values["SESSION_KEY"]>().toEqualTypeOf<Secret | undefined>();
    expectTypeOf<Values["MAIL_FROM"]>().toEqualTypeOf<string>();
  });

  it("types a group as its members or undefined, and a oneOf as { which, values }", () => {
    expectTypeOf<Values["push"]>().toEqualTypeOf<
      { readonly VAPID_PUBLIC_KEY: string; readonly VAPID_PRIVATE_KEY: Secret } | undefined
    >();
    expectTypeOf<Values["mail"]>().toEqualTypeOf<
      | { readonly which: "outbox"; readonly values: { readonly OUTBOX_FILE: string } }
      | {
          readonly which: "smtp";
          readonly values: {
            readonly SMTP_HOST: string;
            readonly SMTP_PORT: number;
            readonly SMTP_PASSWORD: Secret;
          };
        }
    >();
    const optional = envOneOf({
      name: "o",
      required: false,
      groups: {
        a: envGroup({ group: "a", vars: { A: envVar(z.string(), { description: "A." }) } }),
      },
    });
    type Optional = InferEnv<{ o: typeof optional }>["o"];
    expectTypeOf<Optional>().toEqualTypeOf<
      { readonly which: "a"; readonly values: { readonly A: string } } | undefined
    >();
  });

  it("keeps a requiredIn of every mode required, and a schema's own undefined", () => {
    const c = defineEnv({
      prefix: "",
      vars: {
        ALL: envVar(z.string(), {
          description: "x",
          requiredIn: ["production", "development", "test"],
        }),
        NONE: envVar(z.string(), { description: "x", requiredIn: [] }),
        OWN: envVar(z.string().optional(), { description: "x" }),
        OPT_S: envVar(z.string().optional(), { description: "x", secret: true }),
        S: envVar(z.string(), { description: "x", secret: true, requiredIn: ["production"] }),
        D: envVar(z.coerce.number(), { description: "x", default: 1, requiredIn: ["production"] }),
        g: envGroup({
          group: "g",
          switch: "G",
          vars: { M: envVar(z.string(), { description: "m", secret: true }) },
        }),
      },
    });
    type V = InferEnv<ShapeOf<typeof c>>;
    expectTypeOf<V["S"]>().toEqualTypeOf<Secret | undefined>();
    expectTypeOf<V["D"]>().toEqualTypeOf<number>();
    expectTypeOf<V["g"]>().toEqualTypeOf<{ readonly M: Secret } | undefined>();
    expectTypeOf<V["ALL"]>().toEqualTypeOf<string>();
    expectTypeOf<V["NONE"]>().toEqualTypeOf<string | undefined>();
    expectTypeOf<V["OWN"]>().toEqualTypeOf<string | undefined>();
    // An optional secret is a Secret of the value, or undefined: never a Secret holding undefined.
    expectTypeOf<V["OPT_S"]>().toEqualTypeOf<Secret | undefined>();
  });

  it("never promises a value the loader may leave undefined, whatever the schema does with undefined", () => {
    const c = defineEnv({
      prefix: "",
      vars: {
        // Required at run time: the pipe refuses the undefined that .optional() lets in.
        KEY: envVar(z.string().optional().pipe(z.string().min(8)), {
          description: "x",
          secret: true,
        }),
        URL: envVar(z.string().optional().pipe(z.url()), { description: "x" }),
        // Required at run time too, as zod's type of a refinement that narrows says.
        REFINED: envVar(
          z
            .string()
            .optional()
            .refine((v) => v !== undefined),
          { description: "x" },
        ),
        FILLED: envVar(
          z
            .string()
            .optional()
            .transform((v) => v ?? "fb"),
          { description: "x" },
        ),
        UNION: envVar(z.union([z.string(), z.undefined()]), { description: "x" }),
      },
    });
    type V = InferEnv<ShapeOf<typeof c>>;
    expectTypeOf<V["KEY"]>().toEqualTypeOf<Secret>();
    expectTypeOf<V["URL"]>().toEqualTypeOf<string>();
    expectTypeOf<V["REFINED"]>().toEqualTypeOf<string>();
    expectTypeOf<V["FILLED"]>().toEqualTypeOf<string>();
    expectTypeOf<V["UNION"]>().toEqualTypeOf<string | undefined>();
  });

  it("stays sound for a meta whose flags are only known at run time", () => {
    const meta: VarMeta<string> = { description: "x" };
    const spec = envVar(z.string(), meta);
    type V = InferEnv<{ V: typeof spec }>["V"];
    expectTypeOf<V>().toEqualTypeOf<string | Secret | undefined>();
  });

  it("merges two shapes into one value type", () => {
    const a = defineEnv({ prefix: "A_", vars: { X: envVar(z.string(), { description: "x" }) } });
    const b = defineEnv({
      prefix: "B_",
      vars: { Y: envVar(z.coerce.number(), { description: "y" }) },
    });
    const merged = a.merge(b);
    const r = merged.load({
      env: { A_X: "1", B_Y: "2" },
      readFile: () => ({ ok: true, value: "" }),
    });
    if (r.ok) {
      const x: string = r.value.values.X;
      const y: number = r.value.values.Y;
      expect([x, y]).toEqual(["1", 2]);
    }
    const asShape: EnvContract<EnvShape> = merged;
    expect(asShape.prefix).toBe("A_");
  });

  it("types a variable with an array or object default as the schema's output", () => {
    const list = z.string().transform((s) => s.split(","));
    const c = defineEnv({
      prefix: "",
      vars: {
        TAGS: envVar(list, { description: "x", default: ["a"] }),
        FLAGGED: envVar(list, { description: "x", default: ["a"], secret: false }),
        WIDE: envVar(list, { description: "x", default: ["a"] as string[] }),
        FROZEN: envVar(list.readonly(), { description: "x", default: ["a"] }),
        HOST: envVar(
          z.string().transform((s) => ({ host: s, tags: [s] })),
          { description: "x", default: { host: "h", tags: ["t"] } },
        ),
        LATE: envVar(list, { description: "x", default: ["a"], requiredIn: ["production"] }),
      },
    });
    type V = InferEnv<ShapeOf<typeof c>>;
    expectTypeOf<V["TAGS"]>().toEqualTypeOf<string[]>();
    expectTypeOf<V["FLAGGED"]>().toEqualTypeOf<string[]>();
    expectTypeOf<V["WIDE"]>().toEqualTypeOf<string[]>();
    expectTypeOf<V["FROZEN"]>().toEqualTypeOf<readonly string[]>();
    expectTypeOf<V["HOST"]>().toEqualTypeOf<{ host: string; tags: string[] }>();
    expectTypeOf<V["LATE"]>().toEqualTypeOf<string[]>();
    // @ts-expect-error the elements of a default must have the schema's element type
    expect(() => envVar(list, { description: "x", default: [1] })).not.toThrow();
    // @ts-expect-error a readonly schema's default too
    expect(() => envVar(list.readonly(), { description: "x", default: [true] })).not.toThrow();
  });

  it("rejects a default of the wrong type and a value used as the wrong type", () => {
    // @ts-expect-error the default must have the schema's type
    expect(() => envVar(z.coerce.number(), { description: "x", default: "3000" })).not.toThrow();
    const r = appEnv.load({ env: {}, readFile: () => ({ ok: true, value: "" }) });
    if (r.ok) {
      // @ts-expect-error a secret is a Secret, not its string
      const s: string = r.value.values.DATABASE_URL;
      // @ts-expect-error a mode-dependent variable may be undefined
      const o: string = r.value.values.ORIGIN;
      expect([s, o]).toBeDefined();
    }
    expect(r.ok).toBe(false);
  });
});
