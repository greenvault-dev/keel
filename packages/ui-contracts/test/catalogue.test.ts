import { fileURLToPath } from "node:url";
import { compareSnapshot, snapshotFlags } from "@keel-kit/guards/snapshot";
import { describe, expect, it } from "vitest";
import { catalogue } from "../src/catalogue.ts";
import { CONTRACTS, PRIMITIVE_IDS, RECIPE_VALUES, SEND_KEYS } from "../src/index.ts";

describe("catalogue", () => {
  const json = catalogue();

  it("lists every primitive in id order with its contract", () => {
    expect(json.primitives.map((p) => p.id)).toEqual([...PRIMITIVE_IDS]);
    for (const p of json.primitives) {
      expect([p.id, p.states]).toEqual([p.id, [...CONTRACTS[p.id].states]]);
      expect([p.id, p.recipe.map((r) => r.param)]).toEqual([
        p.id,
        Object.keys(RECIPE_VALUES[p.id]),
      ]);
      expect([p.id, p.examples.length > 0]).toEqual([p.id, true]);
    }
  });

  it("writes every axis, size and role prop's type from the contract", () => {
    const drift: string[] = [];
    for (const p of json.primitives) {
      const c = CONTRACTS[p.id];
      const typeOf = (name: string): string | undefined =>
        p.props.find((prop) => prop.name === name)?.type;
      const check = (name: string, values: readonly string[]): void => {
        const type = typeOf(name);
        if (type !== undefined && type !== values.join(" | "))
          drift.push(`${p.id}.${name}: ${type}`);
      };
      if (c.axis !== null && c.registry === null) {
        if (typeOf(c.axis) === undefined) drift.push(`${p.id}.${c.axis}: missing`);
        check(c.axis, c.variants);
      }
      if (c.sizes.length > 0) {
        if (typeOf("size") === undefined) drift.push(`${p.id}.size: missing`);
        check("size", c.sizes);
      }
      if (c.axis !== "role") check("role", c.roles);
    }
    expect(drift).toEqual([]);
  });

  it("writes the composer's send keys and states from their owners", () => {
    const composer = json.primitives.find((p) => p.id === "composer");
    const typeOf = (name: string): string | undefined =>
      composer?.props.find((prop) => prop.name === name)?.type;
    expect([typeOf("sendKey"), typeOf("state")]).toEqual([
      SEND_KEYS.join(" | "),
      CONTRACTS.composer.states.join(" | "),
    ]);
  });

  it("names components as createUi returns them", () => {
    const names = json.primitives.map((p) => p.component);
    expect(names).toContain("KeyValue");
    expect(names).toContain("VirtualList");
    expect(names).toContain("FileDrop");
  });

  it("is plain JSON", () => {
    expect(JSON.parse(JSON.stringify(json))).toEqual(json);
  });

  it("matches its committed snapshot", () => {
    const result = compareSnapshot({
      path: fileURLToPath(new URL("snapshots/catalogue.snap", import.meta.url)),
      actual: `${JSON.stringify(json, null, 2)}\n`,
      ...snapshotFlags(process.env),
    });
    expect(result.ok ? "ok" : result.error.message).toBe("ok");
  });
});
