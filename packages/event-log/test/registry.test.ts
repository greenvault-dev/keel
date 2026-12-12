import type { Json, JsonObject } from "@keel-kit/base";
import { isInvariantError } from "@keel-kit/result";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  composeVersionOf,
  defineEventTypes,
  type EventTypesOptions,
  isTombstone,
  logEventTypes,
  StoredBodyFailures,
} from "../src/registry.ts";

const isObject = (b: Json): b is JsonObject =>
  typeof b === "object" && b !== null && !Array.isArray(b);

// v1 stored "app.named" with `name`; v2 renamed the field to `title`; v3 renamed the type.
const v2 = defineEventTypes({
  prefix: "app.",
  version: 3,
  types: {
    "app.renamed": z.object({ type: z.literal("app.renamed"), title: z.string() }),
  },
  upgrade: {
    1: (b) =>
      isObject(b) && b["type"] === "app.named" ? { type: "app.named", title: b["name"] ?? "" } : b,
    2: (b) => (isObject(b) && b["type"] === "app.named" ? { ...b, type: "app.renamed" } : b),
  },
});

function thrown(fn: () => unknown): unknown {
  try {
    fn();
  } catch (e) {
    return e;
  }
  return undefined;
}

describe("parseStoredBody", () => {
  it("reads the current version", () => {
    expect(v2.parseStoredBody({ type: "app.renamed", title: "t" }, 3)).toEqual({
      ok: true,
      value: { type: "app.renamed", title: "t" },
    });
  });

  it("reads an older version through every upgrade step, a renamed type included", () => {
    const parsed = v2.parseStoredBody({ type: "app.named", name: "old" }, 1);
    expect(parsed).toEqual({ ok: true, value: { type: "app.renamed", title: "old" } });
  });

  it("reads a middle version through the remaining steps", () => {
    const parsed = v2.parseStoredBody({ type: "app.named", title: "mid" }, 2);
    expect(parsed).toEqual({ ok: true, value: { type: "app.renamed", title: "mid" } });
  });

  it("returns unknown_type for an old name at the current version", () => {
    const parsed = v2.parseStoredBody({ type: "app.named", title: "t" }, 3);
    expect(parsed.ok ? undefined : parsed.error.kind).toBe("unknown_type");
  });

  it("returns unknown_type for an older type no step turns into a registered one", () => {
    const parsed = v2.parseStoredBody({ type: "app.dropped" }, 1);
    expect(parsed.ok ? undefined : StoredBodyFailures.toWire(parsed.error)).toMatchObject({
      kind: "unknown_type",
      type: "app.dropped",
    });
  });

  it("returns unknown_type for an older type outside the prefix without upgrading it", () => {
    const parsed = v2.parseStoredBody({ type: "other.named", name: "x" }, 1);
    expect(parsed.ok ? undefined : StoredBodyFailures.toWire(parsed.error)).toMatchObject({
      kind: "unknown_type",
      type: "other.named",
    });
  });

  it("returns unknown_type for a type the registry does not hold, naming it in the message", () => {
    const parsed = v2.parseStoredBody({ type: "app.other" }, 3);
    expect(parsed.ok ? undefined : StoredBodyFailures.toWire(parsed.error)).toEqual({
      kind: "unknown_type",
      message: 'type "app.other" is not registered',
      type: "app.other",
    });
  });

  it("returns unknown_version past the registry's version or below 1", () => {
    for (const v of [4, 0, 1.5]) {
      const parsed = v2.parseStoredBody({ type: "app.renamed", title: "t" }, v);
      expect(parsed.ok ? undefined : parsed.error.kind).toBe("unknown_version");
    }
    const past = v2.parseStoredBody({ type: "app.renamed", title: "t" }, 4);
    expect(past.ok ? undefined : past.error.message).toContain('"app.renamed"');
  });

  it("returns invalid for a body its schema refuses or without a type", () => {
    for (const body of [{ type: "app.renamed", title: 1 }, { title: "t" }, "text"]) {
      const parsed = v2.parseStoredBody(body, 3);
      expect(parsed.ok ? undefined : parsed.error.kind).toBe("invalid");
    }
  });
});

describe("defineEventTypes", () => {
  it("refuses the log. prefix", () => {
    expect(
      isInvariantError(thrown(() => defineEventTypes({ prefix: "log.", version: 1, types: {} }))),
    ).toBe(true);
  });

  it("refuses a prefix without a dot, a name outside the prefix and a dotted bare name", () => {
    const schema = z.object({ type: z.string() });
    const bad: EventTypesOptions<Record<string, z.ZodType>>[] = [
      { prefix: "app", version: 1, types: {} },
      { prefix: "app.", version: 1, types: { "other.x": schema } },
      { prefix: "", version: 1, types: { "a.b": schema } },
      { prefix: "app.", version: 0, types: {} },
      { prefix: "app.", version: 2, types: {}, upgrade: { 2: (b: Json) => b } },
    ];
    for (const o of bad) expect(isInvariantError(thrown(() => defineEventTypes(o)))).toBe(true);
  });
});

describe("composeVersionOf", () => {
  const bare = defineEventTypes({
    prefix: "",
    version: 2,
    types: { message: z.object({ type: z.literal("message") }) },
  });

  it("gives each type its registry's version and always knows the tombstone", () => {
    const versionOf = composeVersionOf(bare, v2);
    expect([
      versionOf({ type: "message" }),
      versionOf({ type: "app.renamed" }),
      versionOf({ type: "log.removed" }),
    ]).toEqual([2, 3, logEventTypes.version]);
  });

  it("throws for an unregistered type", () => {
    expect(isInvariantError(thrown(() => composeVersionOf(bare)({ type: "nope" })))).toBe(true);
  });

  it("throws when two registries overlap", () => {
    const same = defineEventTypes({ prefix: "app.", version: 1, types: {} });
    const nested = defineEventTypes({ prefix: "app.sub.", version: 1, types: {} });
    expect(isInvariantError(thrown(() => composeVersionOf(v2, same)))).toBe(true);
    expect(isInvariantError(thrown(() => composeVersionOf(v2, nested)))).toBe(true);
    const twice = defineEventTypes({
      prefix: "",
      version: 1,
      types: { message: z.object({ type: z.literal("message") }) },
    });
    expect(isInvariantError(thrown(() => composeVersionOf(bare, twice)))).toBe(true);
  });

  it("accepts the log registry passed explicitly", () => {
    expect(composeVersionOf(logEventTypes, bare)({ type: "message" })).toBe(2);
  });
});

describe("isTombstone", () => {
  it("narrows a body to the tombstone, so its key is readable without a cast", () => {
    const bodies: unknown[] = [{ type: "log.removed", key: "k" }, { type: "app.renamed" }, "text"];
    expect(bodies.map((b) => (isTombstone(b) ? b.key : undefined))).toEqual([
      "k",
      undefined,
      undefined,
    ]);
  });
});
