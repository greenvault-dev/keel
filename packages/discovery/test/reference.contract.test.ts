import { describe, expect, it } from "vitest";
import { reference, search } from "../src/index.ts";

describe("discovery reference", () => {
  it("finds the package or primitive by the task, API or component name", () => {
    expect(
      search("streaming chat with approvals")
        .slice(0, 3)
        .map((hit) => hit.name),
    ).toEqual(expect.arrayContaining(["chat-ui", "approval-gate"]));
    expect(search("passkey authentication")[0]?.name).toBe("auth-passkey");
    expect(search("createPasskeys")[0]?.name).toBe("auth-passkey");
    expect(search("Composer")[0]?.kind).toBe("component");
  });
  it("finds native sources without suggesting a Node installation", () => {
    for (const [name, home] of [
      ["ui-apple", "native/apple"],
      ["ui-compose", "native/compose"],
    ]) {
      const entry = reference.packages.find((p) => p.name === name);
      expect(entry).toMatchObject({ packageName: name, home, distribution: "native", node: null });
      expect(entry?.readme).toBeTruthy();
    }
  });
  it("connects the catalogue to JSON-safe specimen values", () => {
    const composer = reference.components.find((c) => c.component === "Composer");
    expect(composer?.examples.some((name) => reference.specimens[name]?.props)).toBe(true);
    expect(reference.schemaVersion).toBe(1);
  });
});
