import { describe, expect, it } from "vitest";
import { artifactPath } from "../src/index.ts";

describe("artifactPath", () => {
  it("joins a plain name and extension inside scratch", () => {
    expect(artifactPath("/scratch/s1/", "shot-1", "png")).toEqual({
      ok: true,
      value: "/scratch/s1/shot-1.png",
    });
  });

  for (const name of ["../escape", "a/b", "/abs", ".hidden", "a..b"]) {
    it(`refuses the name ${name}`, () => {
      const r = artifactPath("/scratch/s1", name, "png");
      expect(r.ok ? "ok" : r.error.kind).toBe("USAGE");
    });
  }

  for (const ext of ["png/../../../etc/x", "", ".png", "a/b", "p g", "abcdefghijk"]) {
    it(`refuses the extension "${ext}"`, () => {
      const r = artifactPath("/scratch/s1", "shot", ext);
      expect(r.ok ? "ok" : r.error.kind).toBe("USAGE");
    });
  }
});
