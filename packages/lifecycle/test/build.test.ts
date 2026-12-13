import { isInvariantError } from "@keel-kit/result";
import { describe, expect, it } from "vitest";
import { BUILD_META_NAME, buildInfo, buildMetaTag } from "../src/build.ts";

describe("buildInfo", () => {
  it.each([
    [
      "production, both set",
      { BUILD_COMMIT: "abc123", BUILD_VERSION: "1.0.0" },
      "production",
      {
        commit: "abc123",
        version: "1.0.0",
      },
    ],
    [
      "values are trimmed",
      { BUILD_COMMIT: " abc123\n", BUILD_VERSION: "1.0.0 " },
      "production",
      {
        commit: "abc123",
        version: "1.0.0",
      },
    ],
    [
      "builtAt when set",
      { BUILD_COMMIT: "a", BUILD_VERSION: "1", BUILD_TIME: "2026-01-01T00:00:00Z" },
      "production",
      {
        commit: "a",
        version: "1",
        builtAt: "2026-01-01T00:00:00Z",
      },
    ],
    ["development reads unknown", {}, "development", { commit: "unknown", version: "unknown" }],
    [
      "test reads unknown for empty",
      { BUILD_COMMIT: "" },
      "test",
      { commit: "unknown", version: "unknown" },
    ],
  ] as const)("%s", (_, env, mode, expected) => {
    expect(buildInfo(env, mode)).toStrictEqual({ ok: true, value: expected });
  });

  it.each([
    ["both unset", {}, ["commit", "version"]],
    ["commit unknown", { BUILD_COMMIT: "unknown", BUILD_VERSION: "1" }, ["commit"]],
    [
      "unknown in any case",
      { BUILD_COMMIT: "Unknown", BUILD_VERSION: " UNKNOWN " },
      ["commit", "version"],
    ],
    ["version blank", { BUILD_COMMIT: "a", BUILD_VERSION: "  " }, ["version"]],
  ] as const)("production refuses %s", (_, env, fields) => {
    const r = buildInfo(env, "production");
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.kind).toBe("build_unknown");
      expect(r.error.fields).toStrictEqual(fields);
      for (const f of fields) expect(r.error.message).toContain(f);
    }
  });

  it("refuses a mode outside the runtime modes instead of reading it as non-production", () => {
    let thrown: unknown;
    try {
      // Plain JavaScript can pass any string; the type alone does not stop it.
      Reflect.apply(buildInfo, undefined, [{}, "staging"]);
    } catch (e) {
      thrown = e;
    }
    expect(isInvariantError(thrown)).toBe(true);
    expect(String(thrown)).toContain("staging");
  });

  it("reads the names the app passes", () => {
    const r = buildInfo({ APP_SHA: "f00", APP_VER: "2", APP_AT: "now" }, "production", {
      commit: "APP_SHA",
      version: "APP_VER",
      builtAt: "APP_AT",
    });
    expect(r).toStrictEqual({ ok: true, value: { commit: "f00", version: "2", builtAt: "now" } });
  });
});

describe("buildMetaTag", () => {
  it("carries the commit under the build-commit name", () => {
    expect(BUILD_META_NAME).toBe("build-commit");
    expect(buildMetaTag({ commit: "abc", version: "1" })).toBe(
      '<meta name="build-commit" content="abc">',
    );
  });

  it("escapes the commit", () => {
    expect(buildMetaTag({ commit: `"><script>&'`, version: "1" })).toBe(
      '<meta name="build-commit" content="&quot;&gt;&lt;script&gt;&amp;&#39;">',
    );
  });
});
