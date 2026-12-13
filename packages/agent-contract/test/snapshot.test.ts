import { describe, expect, it } from "vitest";
import {
  type ContractSnapshot,
  ContractSnapshotSchema,
  diffSnapshot,
  formatDiff,
  formatSnapshot,
  isEmptyDiff,
} from "../src/testing/snapshot.ts";

const committed: ContractSnapshot = {
  engine: "engine",
  version: "1.0.0",
  sections: {
    tools: { read: { family: "read" }, write: { family: "write" } },
    enums: { modes: ["a", "b"] },
  },
};

describe("diffSnapshot", () => {
  it("finds nothing between equal snapshots, whatever their key order", () => {
    const reordered: ContractSnapshot = {
      version: "1.0.0",
      engine: "engine",
      sections: {
        enums: { modes: ["a", "b"] },
        tools: { write: { family: "write" }, read: { family: "read" } },
      },
    };
    const d = diffSnapshot(committed, reordered);
    expect(isEmptyDiff(d)).toBe(true);
    expect(formatDiff(d)).toBe("");
  });

  it("lists additions, removals and changes, sorted by section and key", () => {
    const live: ContractSnapshot = {
      engine: "engine",
      version: "1.1.0",
      sections: {
        tools: {
          write: { family: "shell" },
          grep: { family: "search" },
          apply: { family: "write" },
        },
        enums: { modes: ["a", "b"] },
        limits: { maxTurns: true },
      },
    };
    const d = diffSnapshot(committed, live);
    expect(d).toEqual({
      version: { from: "1.0.0", to: "1.1.0" },
      added: [
        { section: "limits", key: "maxTurns", value: true },
        { section: "tools", key: "apply", value: { family: "write" } },
        { section: "tools", key: "grep", value: { family: "search" } },
      ],
      removed: [{ section: "tools", key: "read", value: { family: "read" } }],
      changed: [
        { section: "tools", key: "write", from: { family: "write" }, to: { family: "shell" } },
      ],
    });
    expect(formatDiff(d)).toBe(
      [
        "version: 1.0.0 -> 1.1.0",
        "+ [limits] maxTurns: true",
        '+ [tools] apply: {"family":"write"}',
        '+ [tools] grep: {"family":"search"}',
        '- [tools] read: {"family":"read"}',
        '~ [tools] write: {"family":"write"} -> {"family":"shell"}',
        "",
      ].join("\n"),
    );
  });

  it("reports an engine change", () => {
    expect(formatDiff(diffSnapshot(committed, { ...committed, engine: "other" }))).toBe(
      "engine: engine -> other\n",
    );
  });
});

describe("formatSnapshot", () => {
  it("writes sorted keys that parse back to the same snapshot", () => {
    const text = formatSnapshot(committed);
    expect(text.endsWith("}\n")).toBe(true);
    expect(text.indexOf('"engine"')).toBeLessThan(text.indexOf('"sections"'));
    expect(text.indexOf('"enums"')).toBeLessThan(text.indexOf('"tools"'));
    const back = ContractSnapshotSchema.parse(JSON.parse(text));
    expect(isEmptyDiff(diffSnapshot(committed, back))).toBe(true);
    expect(formatSnapshot(back)).toBe(text);
  });

  it("keeps a __proto__ key through format, parse and diff", () => {
    const live = ContractSnapshotSchema.parse(
      JSON.parse(
        '{"engine":"e","version":"1","sections":{"tools":{"Edit":{"properties":{"__proto__":{"type":"string"},"path":{"type":"string"}}}}}}',
      ),
    );
    const text = formatSnapshot(live);
    expect(text).toContain('"__proto__"');
    const back = ContractSnapshotSchema.parse(JSON.parse(text));
    expect(isEmptyDiff(diffSnapshot(live, back))).toBe(true);
  });

  it("refuses a value that is not JSON", () => {
    const bad = { engine: "e", version: "1", sections: { limits: { max: 1n } } };
    expect(ContractSnapshotSchema.safeParse(bad).success).toBe(false);
  });
});
