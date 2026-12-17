import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  appendComparison,
  appendRecord,
  initialize,
  initializeComparisons,
  readCoverage,
  readProject,
  referenceDirectory,
} from "../src/node.ts";

const dir = "review/ux";
const reference = dir + "/references/sample";
const assessment = {
  kind: "assess",
  reviewer: "reader",
  summary: "No access yet",
  product: [],
  reference: [],
  equivalence: "unknown",
  limits: "Access pending",
  verdict: "insufficient",
};
function project() {
  const root = mkdtempSync(join(tmpdir(), "ux-compare-"));
  expect(initialize(root, dir).ok).toBe(true);
  expect(initialize(root, reference).ok).toBe(true);
  return root;
}

it("opts in once and reads reference coverage independently without nesting comparisons", () => {
  const root = project();
  expect(referenceDirectory(dir, "sample")).toEqual({ ok: true, value: reference });
  expect(
    appendRecord(
      root,
      "search-reader-desktop",
      {
        kind: "assign",
        reviewer: "reader",
        build: "first",
        summary: "Search the library",
      },
      { dir: reference },
    ).ok,
  ).toBe(true);
  writeFileSync(join(root, reference, "comparisons.json"), "invalid");
  expect(readProject(root, dir)).toEqual(readCoverage(root, dir));
  expect(appendComparison(root, "find", "continuity", assessment, { dir }).ok).toBe(false);
  expect(initializeComparisons(root, dir).ok).toBe(true);
  expect(initializeComparisons(root, dir)).toMatchObject({ ok: false, error: { kind: "exists" } });
  expect(readProject(root, dir)).toMatchObject({
    ok: true,
    value: {
      counts: { unassessed: 1, "in review": 0 },
      comparisons: { references: { sample: { counts: { "in review": 1 } } } },
    },
  });
});

it("validates before appending, detects edited comparisons and leaves the files intact", () => {
  const root = project();
  expect(initializeComparisons(root, dir).ok).toBe(true);
  const options = { dir, ids: { next: () => "one" }, clock: { now: () => 0 } };
  const save = (action: unknown) => appendComparison(root, "find", "continuity", action, options);
  expect(save({ ...assessment, replaces: ["missing"] }).ok).toBe(false);
  expect(save(assessment)).toMatchObject({
    ok: true,
    value: { id: "one", at: "1970-01-01T00:00:00.000Z" },
  });
  expect(save({ ...assessment, summary: "Duplicate ID" }).ok).toBe(false);
  expect(readProject(root, dir)).toMatchObject({
    ok: true,
    value: { comparisons: { rows: [{ history: [{ id: "one" }] }] } },
  });
  const plan = join(root, dir, "comparisons.json");
  renameSync(plan, plan + ".bak");
  expect(readProject(root, dir)).toMatchObject({
    ok: false,
    error: { kind: "invalid", message: expect.stringContaining("comparisons.json") },
  });
  renameSync(plan + ".bak", plan);
  const folder = join(root, dir, "comparisons");
  const names = readdirSync(folder);
  expect(names).toHaveLength(1);
  const file = join(folder, names[0] ?? "");
  const edited = readFileSync(file, "utf8").replace("No access yet", "Changed");
  writeFileSync(file, edited);
  expect(readProject(root, dir)).toMatchObject({ ok: false, error: { kind: "invalid" } });
  expect(readFileSync(file, "utf8")).toBe(edited);
});

it("rejects unsafe reference IDs and refuses symbolic links even for optional files", () => {
  for (const id of ["..", "nested/path", "a\\b", ""])
    expect(referenceDirectory(dir, id).ok).toBe(false);
  const root = project();
  symlinkSync("absent", join(root, dir, "comparisons.json"));
  expect(readProject(root, dir)).toMatchObject({ ok: false, error: { kind: "invalid" } });
  expect(initializeComparisons(root, dir)).toMatchObject({ ok: false, error: { kind: "invalid" } });
});

it("keeps historical decisions readable while preventing new decisions on changed evidence", () => {
  const root = project();
  expect(initializeComparisons(root, dir).ok).toBe(true);
  const save = (value: unknown) => appendComparison(root, "find", "continuity", value, { dir });
  const first = save(assessment);
  if (!first.ok) throw new Error(first.error.message);
  const decision = {
    kind: "decide",
    reviewer: "lead",
    summary: "Wait for access",
    assessment: first.value.id,
    choice: "defer",
  };
  expect(save(decision).ok).toBe(true);
  expect(save({ ...decision, choice: "investigate" }).ok).toBe(true);
  expect(
    appendRecord(
      root,
      "search-reader-desktop",
      { kind: "change", reviewer: "lead", summary: "New edition", build: "next" },
      { dir: reference },
    ).ok,
  ).toBe(true);
  expect(save(decision)).toMatchObject({
    ok: false,
    error: { message: expect.stringContaining("current assessment") },
  });
  expect(readProject(root, dir)).toMatchObject({
    ok: true,
    value: {
      comparisons: {
        revisit: 1,
        conflicts: 1,
        rows: [{ state: "conflict", needsRevisit: true, canDecide: false }],
      },
    },
  });
});
