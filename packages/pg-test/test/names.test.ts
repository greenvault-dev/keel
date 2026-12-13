import { seededRandom } from "@keel-kit/base/testing/random";
import { describe, expect, it } from "vitest";
import {
  checkPrefix,
  cloneName,
  formatMark,
  newSalt,
  parseDatabaseName,
  parseMark,
  staleDatabases,
  templateName,
} from "../src/names.ts";

const FP = "0123456789abcdef".repeat(4);
const saltAt = (at: number, tail = "abcdef"): string => `${at.toString(36)}_${tail}`;

describe("names", () => {
  it("salts a run with its start time and six random base36 characters", () => {
    const made = newSalt(1_700_000_000_000, seededRandom(1));
    expect(made).toMatch(/^loyw3v28_[0-9a-z]{6}$/);
  });

  it("round-trips clone and template names", () => {
    const salt = newSalt(1_700_000_000_000, seededRandom(2));
    expect(parseDatabaseName("app", cloneName("app", salt, "3"))).toEqual({
      kind: "clone",
      startedAt: 1_700_000_000_000,
      salt,
    });
    expect(parseDatabaseName("app", templateName("app", FP))).toEqual({
      kind: "template",
      fingerprint: FP.slice(0, 16),
    });
  });

  it.each([
    ["another prefix", "appx_c_loyw3v28_abcdef_w1"],
    ["a prefix that only starts the same", "app_cache"],
    ["a name with the prefix but another shape", "app_c_loyw3v28_w1"],
    ["the prefix with _ read as a wildcard", "apa_c_loyw3v28_abcdef_w1"],
  ])("does not claim %s", (_, name) => {
    expect(parseDatabaseName("app", name)).toBeUndefined();
  });

  it("keeps the longest prefix's clone names within 63 bytes", () => {
    const prefix = "p".repeat(32);
    expect(
      cloneName(prefix, newSalt(Date.UTC(2200, 0, 1), seededRandom(3)), "9999").length,
    ).toBeLessThanOrEqual(63);
  });

  it.each([
    ["upper case", "App"],
    ["33 bytes", "p".repeat(33)],
    ["pg_", "pg_tests"],
    ["a quote", 'a"b'],
  ])("refuses a prefix with %s", (_, prefix) => {
    expect(() => checkPrefix(prefix)).toThrow(/harness prefix/);
  });

  it.each(["0", "abc", "10000", ""])("refuses the pool slot %j", (slot) => {
    expect(() => cloneName("app", "x_abcdef", slot)).toThrow(/pool slot/);
  });

  it("round-trips a template mark", () => {
    const mark = { fingerprint: FP, state: "ready" as const, usedAt: 42 };
    expect(parseMark(formatMark(mark))).toEqual(mark);
    expect(parseMark(null)).toBeUndefined();
    expect(parseMark("something else")).toBeUndefined();
  });
});

describe("staleDatabases", () => {
  const hour = 3_600_000;
  const now = 10 * hour;
  const live = templateName("app", FP);

  it("drops only this prefix's clones of other runs and templates past staleAfterMs", () => {
    const old = `${"1".repeat(16)}${"0".repeat(48)}`;
    const recent = `${"2".repeat(16)}${"0".repeat(48)}`;
    const databases = [
      { name: `app_c_${saltAt(now - 8 * hour)}_w1`, comment: null },
      { name: `app_c_${saltAt(now - 1 * hour)}_w1`, comment: null },
      { name: `app_c_${saltAt(now - 8 * hour, "zzzzzz")}_w2`, comment: null },
      {
        name: templateName("app", old),
        comment: formatMark({ fingerprint: old, state: "ready", usedAt: now - 9 * hour }),
      },
      {
        name: templateName("app", recent),
        comment: formatMark({ fingerprint: recent, state: "building", usedAt: now - hour }),
      },
      { name: `app_t_${"3".repeat(16)}`, comment: null },
      { name: live, comment: formatMark({ fingerprint: FP, state: "ready", usedAt: 0 }) },
      { name: "app_cache", comment: null },
      { name: `other_c_${saltAt(0)}_w1`, comment: null },
    ];
    expect(
      staleDatabases({
        prefix: "app",
        salt: saltAt(now - 8 * hour, "zzzzzz"),
        template: live,
        now,
        staleAfterMs: 6 * hour,
        databases,
      }),
    ).toEqual([`app_c_${saltAt(now - 8 * hour)}_w1`, templateName("app", old)]);
  });
});
