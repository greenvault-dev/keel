import { expect, it } from "vitest";
import {
  type Assessment,
  type Checked,
  type ComparisonEntry,
  compare,
  coverage,
  parsePlan,
  prepareComparison,
} from "../src/index.ts";

function unwrap<T>(r: Checked<T>): T {
  if (!r.ok) throw new Error(r.error.message);
  return r.value;
}
const at = "2026-06-05T00:00:00.000Z";
const now = Date.parse(at);
const scope = {
  id: "read",
  journey: "find",
  role: "reader",
  device: "phone",
  screens: ["list", "details"],
};
const catalogue = {
  v: 1,
  journeys: [{ id: "find", goal: "Open an item" }],
  variants: [scope, { ...scope, id: "unused" }],
};
const note = { reviewer: "lead", summary: "Keeps selection" };
function report(id: string, prior?: string) {
  const review = {
    ...note,
    kind: "review",
    outcome: "verified",
    runtime: "web",
    screens: scope.screens,
  };
  const base = { v: 1, scope, at };
  return unwrap(
    coverage(catalogue, [
      ...(prior ? [{ ...base, id: prior, action: { ...review, build: prior } }] : []),
      { ...base, id, action: { ...review, build: id, replaces: prior ? [prior] : [] } },
    ]),
  );
}
const product = report("a");
const refs = { shelf: report("b") };
const mapping = {
  id: "resume",
  area: "library",
  level: "area",
  goal: "Return to an item",
  variants: ["read"],
  reference: "shelf",
  paths: ["read"],
  dimensions: ["continuity", "feedback"],
  maxAgeDays: 14,
};
const plan = unwrap(parsePlan({ v: 1, mappings: [mapping] }));
const observed = {
  source: "direct",
  variant: "read",
  observedOn: "2026-06-04",
  context: "Keyboard",
} as const;
const action: Assessment = {
  ...note,
  kind: "assess",
  product: [{ ...observed, review: "a" }],
  reference: [{ ...observed, review: "b" }],
  equivalence: "comparable",
  limits: "Same task and permissions",
  verdict: "comparable",
};
function make(id: string, value: unknown, app = product) {
  return unwrap(
    prepareComparison(plan, app, refs, {
      id,
      at,
      mapping: "resume",
      dimension: "continuity",
      action: value,
    }),
  );
}
const first = make("first", action);
function project(entries: ComparisonEntry[], app = product) {
  return unwrap(compare(plan, app, refs, entries, now));
}

it("counts only mapped paths, permits multiple references and overrides just the selected dimension", () => {
  const alt = {
    ...mapping,
    id: "tap",
    level: "interaction",
    reference: "archive",
    dimensions: ["feedback"],
    overrides: ["resume"],
  };
  const config = unwrap(parsePlan({ v: 1, mappings: [mapping, alt] }));
  const result = unwrap(compare(config, product, { ...refs, archive: report("c") }, [first], now));
  expect(result.coverage).toEqual({
    shelf: { verified: 1, total: 1, percent: 100 },
    archive: { verified: 1, total: 1, percent: 100 },
  });
  expect(result.rows.map((r) => r.state)).toEqual(["assessed", "overridden", "unassessed"]);
  expect(
    prepareComparison(
      config,
      product,
      { ...refs, archive: report("c") },
      { id: "x", mapping: "resume", dimension: "feedback", action, at },
    ).ok,
  ).toBe(false);
  expect(parsePlan({ v: 1, mappings: [{ ...mapping, overrides: ["tap"] }, alt] }).ok).toBe(false);
});
it("requires comparable linked observations on both sides for a verdict", () => {
  const docs = [{ ...observed, source: "documentation" }];
  for (const input of [
    { reference: docs },
    { reference: [] },
    { equivalence: "limited" },
    { reference: [{ ...observed, review: "a" }] },
  ]) {
    expect(compare(plan, product, refs, [make("bad", { ...action, ...input })], now).ok).toBe(
      false,
    );
  }
  expect(
    project([make("gap", { ...action, reference: docs, verdict: "insufficient" })]).rows[0]?.state,
  ).toBe("incomplete");
});
it("preserves independent disagreement, changes and explicit rechecks in any merge order", () => {
  const other = make("other", { ...action, verdict: "trade-offs" });
  expect(project([other, first]).conflicts).toBe(1);
  const agree = make("agreed", { ...action, replaces: ["first", "other"] });
  const choice = make("choice", { ...note, kind: "decide", choice: "adapt", assessment: "agreed" });
  const history = [first, other, agree, choice];
  expect(project(history).rows[0]?.state).toBe("decided");
  expect(unwrap(compare(plan, product, refs, history, Date.parse("2026-06-18"))).revisit).toBe(1);
  expect(unwrap(compare(plan, product, { shelf: report("c", "b") }, history, now)).revisit).toBe(1);
  const next = report("d", "a");
  expect(project(history, next).revisit).toBe(1);
  const again = { ...action, replaces: ["agreed"], recheck: "choice" };
  expect(compare(plan, product, refs, [...history, make("bad", again)], now).ok).toBe(false);
  const final = make("again", { ...again, product: [{ ...observed, review: "d" }] }, next);
  const all = [...history, final];
  const result = project(all, next);
  expect(result.rows[0]).toMatchObject({
    state: "assessed",
    assessments: ["again"],
    decisions: [],
  });
  expect(result).toEqual(project(all.toReversed(), next));
  expect(
    compare(
      plan,
      product,
      refs,
      [first, { ...other, dimension: "feedback", action: { ...action, replaces: ["first"] } }],
      now,
    ).ok,
  ).toBe(false);
});
