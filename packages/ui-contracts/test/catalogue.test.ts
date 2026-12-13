import { fileURLToPath } from "node:url";
import { compareSnapshot, snapshotFlags } from "@keel-kit/guards/snapshot";
import { describe, expect, it } from "vitest";
import { catalogue } from "../src/catalogue.ts";
import {
  CAPABILITIES,
  CONTENT_IDS,
  CONTRACTS,
  eventProp,
  PRIMITIVE_IDS,
  RECIPE_VALUES,
  SEND_KEYS,
} from "../src/index.ts";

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

  it("defines every type name a prop type or a type uses", () => {
    const platform = new Set(["Record", "Blob", "R", "N", "T", "I"]);
    const texts = [
      ...json.primitives.flatMap((p) => p.props.map((prop) => [`${p.id}.${prop.name}`, prop.type])),
      ...Object.entries(json.types).map(([name, t]) => [name, t.type]),
      ["registry", json.registry.type],
    ];
    const undefinedNames = texts.flatMap(([where, text]) =>
      [...(text ?? "").matchAll(/\b[A-Z][A-Za-z]*\b/g)]
        .map((m) => m[0])
        .filter((name) => !platform.has(name) && !Object.hasOwn(json.types, name))
        .map((name) => `${where}: ${name}`),
    );
    expect(undefinedNames).toEqual([]);
    const unused = Object.keys(json.types).filter(
      (name) =>
        name !== json.registry.type &&
        !platform.has(name) &&
        !texts.some(([, text]) => new RegExp(`\\b${name}\\b`).test(text ?? "")),
    );
    expect(unused).toEqual(["N", "T"].filter((n) => unused.includes(n)));
  });

  it("writes no type with a bare or untyped member", () => {
    const loose = json.primitives.flatMap((p) =>
      p.props
        .filter((prop) => /[{;]\s*\w+\??\s*[;}]|\(\w+\)/.test(prop.type))
        .map((prop) => `${p.id}.${prop.name}: ${prop.type}`),
    );
    expect(loose).toEqual([]);
  });

  it("reports every event through a callback prop, and every callback prop is an event", () => {
    const drift: string[] = [];
    for (const p of json.primitives) {
      const names = new Set(p.props.map((prop) => prop.name));
      const routed = new Set<string>();
      for (const e of p.events) {
        const [head = ""] = e.prop.split(".");
        routed.add(head);
        if (!names.has(head)) drift.push(`${p.id} event ${e.name}: no prop ${e.prop}`);
      }
      for (const name of names) {
        if (/^on[A-Z]/.test(name) && !routed.has(name)) drift.push(`${p.id}.${name}: no event`);
      }
    }
    expect(drift).toEqual([]);
    expect(eventProp("press", "long-press")).toBe("onLongPress");
    expect(eventProp("section", "action")).toBe("action.onPress");
    expect(eventProp("notice", "timeout")).toBe("onDismiss");
  });

  it("explains every capability and content module, and the fields of an entry", () => {
    expect(Object.keys(json.capabilities)).toEqual([...CAPABILITIES]);
    expect(json.content.map((c) => c.id)).toEqual([...CONTENT_IDS]);
    for (const field of ["tier", "events", "capabilities", "states", "examples"])
      expect(json.glossary[field]?.length ?? 0).toBeGreaterThan(20);
    expect(json.registry.rules.length).toBeGreaterThan(5);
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
