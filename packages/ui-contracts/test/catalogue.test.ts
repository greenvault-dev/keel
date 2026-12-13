import { fileURLToPath } from "node:url";
import { compareSnapshot, snapshotFlags } from "@keel-kit/guards/snapshot";
import { describe, expect, it } from "vitest";
import { type CatalogueEntry, type CatalogueProp, catalogue } from "../src/catalogue.ts";
import {
  CAPABILITIES,
  CONTENT_IDS,
  CONTRACTS,
  eventProp,
  PRIMITIVE_IDS,
  RECIPE_VALUES,
  SEND_KEYS,
} from "../src/index.ts";
import { SPECIMENS } from "../src/specimens.ts";

/** A closed set as TypeScript writes it: each string literal in double quotes. */
const literals = (values: readonly string[]): string =>
  values.map((v) => JSON.stringify(v)).join(" | ");

/** Every prop a primitive can take: its shared props and those of each member. */
const allProps = (p: CatalogueEntry): readonly CatalogueProp[] => [
  ...p.props,
  ...p.members.flatMap((m) => m.props),
];

const byText = (a: string, b: string): number => a.localeCompare(b);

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
        if (type !== undefined && type !== literals(values)) drift.push(`${p.id}.${name}: ${type}`);
      };
      if (c.axis !== null && c.registry === null && p.members.length > 0) {
        // Each member's axis prop takes exactly its values, and the members cover the variants once.
        const axis = c.axis;
        for (const m of p.members) {
          const type = m.props.find((prop) => prop.name === axis)?.type;
          if (type !== literals(m.values))
            drift.push(`${p.id}.${axis} of ${m.values.join(", ")}: ${String(type)}`);
        }
        const covered = p.members.flatMap((m) => m.values);
        if (covered.toSorted(byText).join() !== c.variants.toSorted(byText).join())
          drift.push(`${p.id} members cover ${covered.join(", ")}`);
        if (
          p.members.filter((m) => m.props.some((prop) => prop.name === axis && prop.optional))
            .length !== 1
        )
          drift.push(`${p.id}: not exactly one member takes a missing ${axis}`);
      } else if (c.axis !== null && c.registry === null) {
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
      literals(SEND_KEYS),
      literals(CONTRACTS.composer.states),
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
      ...json.primitives.flatMap((p) =>
        allProps(p).map((prop) => [`${p.id}.${prop.name}`, prop.type]),
      ),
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
      allProps(p)
        .filter((prop) => /[{;]\s*\w+\??\s*[;}]|\(\w+\)/.test(prop.type))
        .map((prop) => `${p.id}.${prop.name}: ${prop.type}`),
    );
    expect(loose).toEqual([]);
  });

  it("reports every event through a callback prop, and every callback prop is an event", () => {
    const drift: string[] = [];
    for (const p of json.primitives) {
      const names = new Set(allProps(p).map((prop) => prop.name));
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

  it("quotes every literal, so a bare word in a type is a type name, a keyword or a member name", () => {
    const keywords = new Set([
      "string",
      "number",
      "boolean",
      "null",
      "unknown",
      "void",
      "true",
      "keyof",
      "readonly",
    ]);
    const texts = [
      ...json.primitives.flatMap((p) =>
        allProps(p).map((prop) => [`${p.id}.${prop.name}`, prop.type]),
      ),
      ...Object.entries(json.types).map(([name, t]) => [name, t.type]),
    ];
    const bare = texts.flatMap(([where = "", text = ""]) =>
      [
        ...text
          .replaceAll(/"[^"]*"/g, '""')
          .matchAll(/(?<![.[\w])([a-z][A-Za-z]*)\b(?!\??:|\(|\])/g),
      ]
        .map((m) => m[1] ?? "")
        .filter((word) => !keywords.has(word))
        .map((word) => `${where}: ${word}`),
    );
    expect(bare).toEqual([]);
  });

  it("requires of each specimen only props its member takes, and every one of them", () => {
    const drift: string[] = [];
    for (const s of SPECIMENS) {
      const p = json.primitives.find((x) => x.id === s.id);
      if (p === undefined) continue;
      const axis = CONTRACTS[s.id].axis;
      const given: object = s.props;
      const value: unknown = axis === null ? undefined : Reflect.get(given, axis);
      const member =
        p.members.length === 0 || axis === null
          ? undefined
          : value === undefined
            ? p.members.find((m) => m.props.some((prop) => prop.name === axis && prop.optional))
            : p.members.find((m) => m.values.some((v) => v === value));
      if (p.members.length > 0 && member === undefined) drift.push(`${s.name}: no member`);
      const takes = [...p.props, ...(member?.props ?? [])];
      for (const prop of takes)
        if (!prop.optional && !Object.hasOwn(given, prop.name))
          drift.push(`${s.name}: no ${prop.name}`);
      for (const name of Object.keys(given))
        if (!takes.some((prop) => prop.name === name)) drift.push(`${s.name}: takes no ${name}`);
    }
    expect(drift).toEqual([]);
  });

  it("ties a field's value type and callbacks to its kind", () => {
    const field = json.primitives.find((p) => p.id === "field");
    const of = (kind: string, name: string): string | undefined =>
      field?.members.find((m) => m.values.includes(kind))?.props.find((p) => p.name === name)?.type;
    expect(field?.props.some((p) => p.name === "options" || p.name === "value")).toBe(false);
    expect([of("text", "value"), of("tags", "value"), of("select", "options")]).toEqual([
      "string",
      "string[]",
      "OptionProps[]",
    ]);
    expect([of("text", "options"), of("tags", "onInput"), of("select", "onSubmit")]).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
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
