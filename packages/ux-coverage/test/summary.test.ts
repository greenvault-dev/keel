import { expect, it } from "vitest";
import {
  type Checked,
  type ComparisonEntry,
  compare,
  coverage,
  displayLabel,
  parseCatalogue,
  parsePlan,
  prepareComparison,
  reportFor,
} from "../src/index.ts";

function unwrap<T>(result: Checked<T>): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

const at = "2026-03-01T00:00:00Z";
const fields = { journey: "find", role: "reader", screens: ["list", "item"] };
const scope = { ...fields, id: "small", device: "phone" };
const catalogue = {
  v: 1,
  label: "Books",
  labels: { list: "Übersicht" },
  journeys: [{ id: "find", goal: "Find a book", area: "library" }],
  templates: [{ ...fields, id: "read", watch: ["src/books"] }],
  variants: [
    { id: "small", template: "read", device: "phone" },
    { id: "wide", template: "read", device: "desktop" },
  ],
};
const note = { reviewer: "a", summary: "Selection lost" };
const review = {
  ...note,
  kind: "review",
  build: "one",
  runtime: "web",
  screens: fields.screens,
  outcome: "verified",
  taskResult: "failed",
};
const record = (id: string, action: unknown) => ({ v: 1, at, id, scope, action });
const failed = record("trial", review);
const finding = record("issue", { ...note, kind: "finding", review: "trial", priority: "high" });
const report = unwrap(coverage(catalogue, [failed, finding]));

const mapping = {
  id: "open",
  area: "library",
  level: "area",
  goal: "Open",
  variants: ["small"],
  reference: "other",
  paths: ["small"],
  dimensions: ["clarity", "continuity"],
  maxAgeDays: 1,
};

it("expands templates without changing record identity and keeps display names apart from IDs", () => {
  const resolved = unwrap(parseCatalogue(catalogue));
  expect(resolved.variants[0]).toEqual({ ...scope, watch: ["src/books"] });
  expect(unwrap(coverage(resolved, [failed, finding]))).toEqual(report);
  expect(displayLabel(report, "list")).toBe("Übersicht");
  expect(displayLabel(report, "constructor")).toBe("constructor");
  expect(coverage({ ...catalogue, templates: [] }, []).ok).toBe(false);
  expect(
    coverage({ ...catalogue, templates: [...catalogue.templates, ...catalogue.templates] }, []).ok,
  ).toBe(false);
  expect(
    coverage({ ...catalogue, templates: [{ ...fields, id: "read", role: "author" }] }, [failed]).ok,
  ).toBe(false);
});

it("counts observations, access, goals and open priorities separately across peers", () => {
  const limited = record("trial", {
    ...review,
    outcome: "blocked",
    access: "blocked",
    screens: ["list"],
  });
  const other = unwrap(coverage(catalogue, [limited, finding]));
  const plan = unwrap(parsePlan({ v: 1, mappings: [mapping, { ...mapping, id: "again" }] }));
  const result = unwrap(compare(plan, report, { other }, [], Date.parse(at)));
  expect(result.coverage.other).toEqual({ verified: 0, total: 1, percent: 0 });
  expect(result.overall).toMatchObject({
    counts: { verified: 1, blocked: 1, unassessed: 2 },
    taskResults: { failed: 2, unknown: 2 },
    observationCounts: { full: 1, partial: 1, none: 2 },
    accessCounts: { blocked: 1, unknown: 3 },
    openFindings: 2,
    priorities: { high: 2 },
    areas: [{ area: "library", openFindings: 2 }],
    roles: [{ role: "reader", openFindings: 2 }],
    devices: [
      { device: "phone", openFindings: 2 },
      { device: "desktop", openFindings: 0 },
    ],
  });
  const filtered = reportFor(report.rows.slice(1), report);
  expect(filtered).toMatchObject({
    label: "Books",
    openFindings: 0,
    taskResults: { failed: 0, unknown: 1 },
  });
  expect(coverage(catalogue, [record("contradiction", { ...review, access: "blocked" })]).ok).toBe(
    false,
  );
});

it("separates incomplete evidence, pending and historical decisions, disputes and staleness", () => {
  const plan = unwrap(parsePlan({ v: 1, mappings: [mapping] }));
  const refs = { other: report };
  const make = (id: string, action: unknown) =>
    unwrap(
      prepareComparison(plan, report, refs, {
        id,
        action,
        at,
        mapping: "open",
        dimension: "clarity",
      }),
    );
  const gap = {
    ...note,
    kind: "assess",
    product: [],
    reference: [
      { source: "blocked", variant: "small", observedOn: "2026-03-01", context: "No access" },
    ],
    equivalence: "unknown",
    limits: "Access denied",
    verdict: "insufficient",
  };
  const first = make("gap", gap);
  const choice = { ...note, kind: "decide", assessment: "gap", choice: "investigate" };
  const decision = make("decision", choice);
  const project = (entries: ComparisonEntry[], now = at) =>
    unwrap(compare(plan, report, refs, entries, Date.parse(now))).rows[0];
  expect(project([first])).toMatchObject({ evidenceState: "incomplete", decisionState: "pending" });
  const history = [first, decision];
  expect(project(history)).toMatchObject({
    evidenceState: "incomplete",
    decisionState: "recorded",
    stale: false,
  });
  expect(
    project([...history, make("delay", { ...choice, choice: "defer" })], "2026-03-02"),
  ).toMatchObject({
    evidenceState: "incomplete",
    decisionState: "recorded",
    disputed: true,
    stale: true,
  });
  expect(project([...history, make("next", { ...gap, replaces: ["gap"] })])).toMatchObject({
    decisionState: "pending",
    decisions: [],
  });
  const retired = unwrap(parsePlan({ v: 1, mappings: [{ ...mapping, retired: true }] }));
  expect(unwrap(compare(retired, report, refs, history, Date.parse(at))).rows[0]).toMatchObject({
    state: "retired",
    decisionState: "inactive",
    evidenceState: "inactive",
    history: [decision, first],
  });
});
