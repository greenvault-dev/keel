import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  appendRecord,
  importBatch,
  initialize,
  initializeComparisons,
  readProject,
} from "../src/node.ts";

const dir = "review";
const variant = "search-reader-desktop";
const stamp = { v: 1, id: "round-a", at: "2026-01-03T12:00:00Z" };
const note = { reviewer: "reader", summary: "$visit" };
const visit = {
  key: "visit",
  variant,
  action: {
    ...note,
    kind: "review",
    build: "first",
    runtime: "web",
    screens: ["library", "details"],
    outcome: "verified",
  },
};
const finding = { key: "gap", variant, action: { ...note, kind: "finding", review: "$visit" } };
function project() {
  const root = mkdtempSync(join(tmpdir(), "ux-intake-"));
  expect(initialize(root, dir).ok).toBe(true);
  return root;
}

it("validates the entire batch before writing and only resolves record links", () => {
  const root = project();
  const run = (...items: unknown[]) => importBatch(root, dir, { ...stamp, items });
  expect(run(visit, visit).ok).toBe(false);
  expect(run(visit, { ...finding, action: { ...finding.action, review: "$missing" } }).ok).toBe(
    false,
  );
  expect(run(visit, { ...finding, reference: "absent" }).ok).toBe(false);
  expect(run(visit, { ...finding, action: { ...finding.action, unexpected: "field" } }).ok).toBe(
    false,
  );
  const batch = { ...stamp, items: [visit, finding] };
  const preview = importBatch(root, dir, batch, true);
  if (!preview.ok) throw new Error(preview.error.message);
  expect(preview.value).toMatchObject({ dryRun: true, added: 2, skipped: 0 });
  expect(readdirSync(join(root, dir))).toEqual(["catalogue.json"]);

  // A retry can find an already written prefix after interruption.
  expect(run(visit).ok).toBe(true);
  expect(importBatch(root, dir, batch)).toMatchObject({
    ok: true,
    value: { added: 1, skipped: 1, ids: preview.value.ids },
  });
  expect(run({ ...visit, action: { ...visit.action, summary: "changed" } }).ok).toBe(false);
  expect(readProject(root, dir)).toMatchObject({
    ok: true,
    value: { openFindings: 1, rows: [{ findings: [{ summary: "$visit" }] }] },
  });
});

it("pins cross-catalogue assessments and retries without rewriting a historical decision", () => {
  const root = project();
  expect(initialize(root, dir + "/references/sample").ok).toBe(true);
  expect(initializeComparisons(root, dir).ok).toBe(true);
  const scope = { mapping: "find", dimension: "continuity" };
  const observation = { variant, source: "direct", observedOn: "2026-01-02", context: "Keyboard" };
  const assessment = {
    key: "pair",
    ...scope,
    action: {
      ...note,
      kind: "assess",
      product: [{ ...observation, review: "$visit" }],
      reference: [{ ...observation, review: "$other" }],
      equivalence: "comparable",
      limits: "Keyboard only",
      verdict: "comparable",
    },
  };
  const decision = {
    key: "keep",
    ...scope,
    action: { ...note, kind: "decide", choice: "keep", assessment: "$pair", findings: ["$gap"] },
  };
  const batch = {
    ...stamp,
    items: [visit, finding, { ...visit, key: "other", reference: "sample" }, assessment, decision],
  };
  const run = () => importBatch(root, dir, batch);
  expect(run()).toMatchObject({ ok: true, value: { added: 5, skipped: 0 } });
  expect(appendRecord(root, variant, { ...note, kind: "change", build: "next" }, { dir }).ok).toBe(
    true,
  );
  expect(run()).toMatchObject({ ok: true, value: { added: 0, skipped: 5 } });
  expect(
    importBatch(root, dir, { ...stamp, items: [...batch.items, { ...decision, key: "new" }] }),
  ).toMatchObject({ ok: false, error: { message: expect.stringContaining("current assessment") } });
  expect(readProject(root, dir)).toMatchObject({
    ok: true,
    value: { comparisons: { revisit: 1, rows: [{ state: "revisit" }] } },
  });
});
