import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { uiRules } from "@keel-kit/ui-guard";
import { expect, it } from "vitest";
import {
  type Action,
  type Checked,
  coverage,
  type Entry,
  matchesChange,
  scopeOf,
} from "../src/index.ts";
import { appendRecord, initialize, readCoverage } from "../src/node.ts";

const variant = {
  id: "read",
  journey: "find",
  device: "phone",
  role: "reader",
  screens: ["list", "item"],
  watch: ["src/list"],
};
const catalogue = {
  v: 1,
  journeys: [{ id: "find", goal: "Open a saved item" }],
  variants: [variant],
};
const note = { reviewer: "a", summary: "Opened an item" };
const review = {
  ...note,
  kind: "review",
  build: "first",
  runtime: "simulator",
  screens: variant.screens,
  outcome: "verified",
} as const;
function record(id: string, action: Action): Entry {
  return { v: 1, id, at: "2026-01-01T00:00:00.000Z", scope: scopeOf(variant), action };
}
function unwrap<T>(result: Checked<T>): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}
it("keeps parallel observations and resolves disagreement by explicit links in any merge order", () => {
  const a = record("a", { ...review, taskResult: "failed" });
  const b = record("b", { ...review, reviewer: "b", taskResult: "succeeded" });
  const disputed = unwrap(coverage(catalogue, [a, b]));
  expect(disputed).toEqual(unwrap(coverage(catalogue, [b, a])));
  expect(disputed.counts.revisit).toBe(1);
  expect(disputed.conflicts).toBe(1);
  const c = record("c", { ...note, kind: "resolve", replaces: ["a", "b"], keep: "b" });
  const settled = unwrap(coverage(catalogue, [c, a, b]));
  expect(settled.counts.verified).toBe(1);
  expect(settled.rows[0]?.history).toHaveLength(3);
  const d = record("d", { ...note, kind: "change", build: "next" });
  expect(unwrap(coverage(catalogue, [d, b, a])).rows[0]?.reviewHeads).toEqual(["a", "b"]);
  expect(unwrap(coverage(catalogue, [d, c, b, a])).counts.revisit).toBe(1);
  expect(matchesChange(variant, ["src/list/view.ts"])).toBe(true);
  expect(matchesChange(variant, ["src/listing/view.ts"])).toBe(false);
});
it("keeps finding rechecks independent and a contested fix open", () => {
  const records = [
    record("a", review),
    record("b", { ...note, kind: "finding", review: "a" }),
    record("c", { ...review, build: "next", replaces: ["a"] }),
  ];
  const check = { ...note, kind: "recheck", review: "c", finding: "b", replaces: ["b"] } as const;
  const fixed = record("d", { ...check, replaces: ["b"], outcome: "fixed" });
  const again = record("e", { ...check, replaces: ["b"], outcome: "open" });
  expect(unwrap(coverage(catalogue, [...records, fixed])).openFindings).toBe(0);
  const report = unwrap(coverage(catalogue, [...records, fixed, again]));
  expect(report).toMatchObject({ openFindings: 1, conflicts: 1, counts: { verified: 1 } });
  expect(
    unwrap(
      coverage(catalogue, [
        ...records,
        again,
        fixed,
        record("f", { ...check, replaces: ["d", "e"], outcome: "fixed" }),
      ]),
    ).openFindings,
  ).toBe(0);
});
it("rejects unsafe evidence, incomplete verification, broken links, cycles and ID reuse", () => {
  const a = record("a", review);
  const authenticated = new URL("https://example.invalid");
  authenticated.username = "reader";
  for (const records of [
    [a, a],
    [{ ...a, v: 2 }],
    [record("b", { ...review, evidence: ["../secret"] })],
    [record("b", { ...review, evidence: [authenticated.href] })],
    [record("b", { ...review, screens: ["list"] })],
    [record("b", { ...review, replaces: ["gone"] })],
    [record("a", { ...review, replaces: ["b"] }), record("b", { ...review, replaces: ["a"] })],
  ]) {
    expect(coverage(catalogue, records).ok).toBe(false);
  }
  expect(coverage({ ...catalogue, variants: [{ ...variant, role: "writer" }] }, [a]).ok).toBe(
    false,
  );
});
it("creates records once and detects changed files without moving them", () => {
  const root = mkdtempSync(join(tmpdir(), "ux-review-"));
  unwrap(initialize(root));
  expect(initialize(root).ok).toBe(false);
  const id = unwrap(readCoverage(root)).rows[0]?.variant.id ?? "";
  const options = { ids: { next: () => "same" } };
  const action = { ...note, kind: "assign", build: "first" };
  unwrap(appendRecord(root, id, action, options));
  expect(appendRecord(root, id, action, options).ok).toBe(false);
  expect(unwrap(readCoverage(root)).counts["in review"]).toBe(1);
  const folder = join(root, "docs/ux/records");
  const file = join(folder, readdirSync(folder)[0] ?? "");
  const edited = readFileSync(file, "utf8").replace("first", "other");
  writeFileSync(file, edited);
  expect(readCoverage(root).ok).toBe(false);
  expect(readFileSync(file, "utf8")).toBe(edited);
});
it("composes the dashboard from the application primitives", () => {
  const dir = new URL("../dashboard/", import.meta.url);
  for (const path of readdirSync(dir).filter(
    (p) => /\.tsx?$/.test(p) && !p.endsWith(".config.ts"),
  )) {
    const text = readFileSync(new URL(path, dir), "utf8");
    for (const rule of uiRules("app", { renderer: "ui-web", registryModule: "registry.ts" }))
      expect(rule.scan({ path, text }), path + " " + rule.id).toEqual([]);
  }
});
