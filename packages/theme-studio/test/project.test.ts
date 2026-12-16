import { colourTheme, themePreset } from "@keel-kit/theme/authoring";
import { describe, expect, it } from "vitest";
import { projectFile, readProject, startProject } from "../src/project.ts";

describe("Studio project exchange", () => {
  const base = startProject(themePreset("clay"));
  const palette = { ...base.palette, accent: "muted", ground: "warm" } as const;
  const file = projectFile({
    ...base,
    palette,
    doc: colourTheme(base.doc, palette, "related"),
    locks: ["colours", "typography"],
  });

  it("transfers palette, chart and locks but saves to the active ID", () => {
    const imported = readProject(JSON.stringify(file), "destination");
    expect(imported).toEqual({
      preset: "clay",
      palette,
      locks: file.locks,
      doc: { ...file.doc, id: "destination" },
    });
  });
  it("rejects malformed or ambiguous project state as a unit", () => {
    for (const change of [
      { locks: ["shape", "shape"] },
      { locks: ["unknown"] },
      { preset: "missing" },
      { palette: { ...palette, seed: "broken" } },
      { doc: { ...file.doc, label: "" } },
      { format: "future" },
    ]) {
      expect(readProject(JSON.stringify({ ...file, ...change }), "destination")).toBeNull();
    }
  });
});
