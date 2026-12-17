import { jsonEqual } from "@keel-kit/base";
import { ok } from "@keel-kit/result";
import { z } from "zod";
import type { CoverageRow, Report } from "./index.ts";
import { retainedResults, type Summary, summarize } from "./summary.ts";
import {
  type Checked,
  distinct,
  evidence,
  ids,
  invalid,
  link,
  linkProblems,
  parse,
  plainId,
  text,
} from "./validation.ts";

const levels = ["area", "journey", "interaction"] as const;
const sources = ["direct", "documentation", "recollection", "blocked"] as const;
const equivalences = ["comparable", "limited", "different", "unknown"] as const;
const verdicts = [
  "product stronger",
  "reference stronger",
  "comparable",
  "trade-offs",
  "insufficient",
  "not applicable",
] as const;
const choices = ["adopt", "adapt", "keep", "defer", "investigate"] as const;

export interface Mapping {
  id: string;
  area: string;
  goal: string;
  level: (typeof levels)[number];
  variants: string[];
  reference: string;
  paths: string[];
  dimensions: string[];
  overrides?: string[] | undefined;
  maxAgeDays?: number | undefined;
  retired?: boolean | undefined;
}
export interface ComparisonPlan {
  v: 1;
  mappings: Mapping[];
}
export interface Observation {
  variant: string;
  source: (typeof sources)[number];
  review?: string | undefined;
  observedOn: string;
  context: string;
  evidence?: string[] | undefined;
}
interface Note {
  reviewer: string;
  summary: string;
  replaces?: string[] | undefined;
}
export interface Assessment extends Note {
  kind: "assess";
  product: Observation[];
  reference: Observation[];
  equivalence: (typeof equivalences)[number];
  limits: string;
  verdict: (typeof verdicts)[number];
  recheck?: string | undefined;
}
export interface Decision extends Note {
  kind: "decide";
  assessment: string;
  choice: (typeof choices)[number];
  findings?: string[] | undefined;
  issue?: string | undefined;
}
export interface ComparisonEntry {
  v: 1;
  id: string;
  at: string;
  mapping: string;
  dimension: string;
  scope: Pick<Mapping, "area" | "goal" | "level" | "variants" | "reference" | "paths">;
  heads: { product: string[]; reference: string[] };
  action: Assessment | Decision;
}
export interface ComparisonRow {
  mapping: Mapping;
  dimension: string;
  state:
    | "unassessed"
    | "incomplete"
    | "assessed"
    | "decided"
    | "revisit"
    | "conflict"
    | "retired"
    | "overridden";
  reasons: string[];
  evidenceState: "unassessed" | "incomplete" | "sufficient" | "not applicable" | "inactive";
  decisionState: "unassessed" | "pending" | "recorded" | "inactive";
  disputed: boolean;
  stale: boolean;
  needsRevisit: boolean;
  canDecide: boolean;
  assessments: string[];
  decisions: string[];
  history: ComparisonEntry[];
}
export interface ComparisonReport {
  overall: Summary;
  references: Record<string, Report>;
  rows: ComparisonRow[];
  conflicts: number;
  revisit: number;
  coverage: Record<string, { verified: number; total: number; percent: number | null }>;
}

const scope = z.strictObject({
  area: text,
  goal: text,
  level: z.enum(levels),
  variants: ids.min(1),
  reference: plainId,
  paths: ids.min(1),
});
const planSchema: z.ZodType<ComparisonPlan> = z.strictObject({
  v: z.literal(1),
  mappings: z
    .array(
      scope.extend({
        id: plainId,
        dimensions: ids.min(1),
        overrides: ids.optional(),
        maxAgeDays: z.int().positive().optional(),
        retired: z.boolean().optional(),
      }),
    )
    .min(1),
});
const observation = z.strictObject({
  variant: plainId,
  source: z.enum(sources),
  review: plainId.optional(),
  observedOn: z.iso.date(),
  context: text,
  evidence: evidence.optional(),
});
const note = { reviewer: plainId, summary: text, replaces: ids.min(1).optional() };
const entrySchema: z.ZodType<ComparisonEntry> = z.strictObject({
  v: z.literal(1),
  id: plainId,
  at: z.iso.datetime(),
  mapping: plainId,
  dimension: plainId,
  scope,
  heads: z.strictObject({ product: ids, reference: ids }),
  action: z.discriminatedUnion("kind", [
    z.strictObject({
      ...note,
      kind: z.literal("assess"),
      product: z.array(observation),
      reference: z.array(observation),
      equivalence: z.enum(equivalences),
      limits: text,
      verdict: z.enum(verdicts),
      recheck: plainId.optional(),
    }),
    z.strictObject({
      ...note,
      kind: z.literal("decide"),
      assessment: plainId,
      choice: z.enum(choices),
      findings: ids.optional(),
      issue: link.optional(),
    }),
  ]),
});

export function parsePlan(raw: unknown): Checked<ComparisonPlan> {
  const r = parse(planSchema, raw, "comparisons");
  if (!r.ok) return r;
  const mappings = r.value.mappings;
  if (!distinct(mappings.map((m) => m.id))) return invalid("Duplicate mapping ID");
  if (!distinct([...new Set(mappings.map((m) => m.reference))].map((id) => id.toLowerCase())))
    return invalid("Reference IDs must differ by more than case");
  for (const m of mappings)
    for (const id of m.overrides ?? []) {
      const base = mappings.find((b) => b.id === id);
      if (
        !base ||
        base.area !== m.area ||
        levels.indexOf(base.level) >= levels.indexOf(m.level) ||
        !base.dimensions.some((d) => m.dimensions.includes(d)) ||
        !base.variants.every((v) => m.variants.includes(v))
      )
        return invalid(
          m.id +
            " must override a broader mapping in the same area for shared dimensions and all its product paths. Split a broader mapping for a narrower exception.",
        );
    }
  return r;
}
export function parseComparison(raw: unknown): Checked<ComparisonEntry> {
  return parse(entrySchema, raw, "comparison");
}

function scopeOf({
  area,
  goal,
  level,
  variants,
  reference,
  paths,
}: Mapping): ComparisonEntry["scope"] {
  return { area, goal, level, variants, reference, paths };
}
interface Pair {
  product: CoverageRow[];
  reference: CoverageRow[];
}
const select = (report: Report, selected: string[]) =>
  report.rows.filter((row) => selected.includes(row.variant.id));
const orderedHeads = (items: CoverageRow[]) => items.flatMap((row) => row.heads).toSorted();
function pair(m: Mapping, product: Report, references: Record<string, Report>): Checked<Pair> {
  if (!Object.hasOwn(references, m.reference)) return invalid("Unknown reference " + m.reference);
  const reference = references[m.reference];
  if (!reference) return invalid("Missing catalogue " + m.reference);
  const rows = { product: select(product, m.variants), reference: select(reference, m.paths) };
  if (rows.product.length !== m.variants.length || rows.reference.length !== m.paths.length)
    return invalid(m.id + " links an unknown product or reference variant");
  if (!m.retired && [...rows.product, ...rows.reference].some((row) => row.variant.retired))
    return invalid(m.id + " uses a retired variant. Retire this mapping and add a new ID.");
  return ok(rows);
}
function snapshot(rows: Pair): ComparisonEntry["heads"] {
  return { product: orderedHeads(rows.product), reference: orderedHeads(rows.reference) };
}
function inactive(plan: ComparisonPlan, m: Mapping, dimension: string) {
  if (m.retired) return "retired";
  if (
    plan.mappings.some(
      (other) =>
        !other.retired && other.overrides?.includes(m.id) && other.dimensions.includes(dimension),
    )
  )
    return "overridden";
  return undefined;
}

export function prepareComparison(
  plan: ComparisonPlan,
  product: Report,
  references: Record<string, Report>,
  draft: { id: string; at: string; mapping: string; dimension: string; action: unknown },
): Checked<ComparisonEntry> {
  const m = plan.mappings.find((item) => item.id === draft.mapping);
  if (!m || !m.dimensions.includes(draft.dimension)) return invalid("Expected a mapped dimension");
  const rows = pair(m, product, references);
  if (!rows.ok) return rows;
  if (inactive(plan, m, draft.dimension)) return invalid("Expected an active mapping");
  return parseComparison({ v: 1, ...draft, scope: scopeOf(m), heads: snapshot(rows.value) });
}

function links(a: ComparisonEntry["action"]): string[] {
  const targets = a.kind === "decide" ? [a.assessment] : a.recheck ? [a.recheck] : [];
  return [...targets, ...(a.replaces ?? [])];
}
const sides = ["product", "reference"] as const;
function validateEvidence(e: ComparisonEntry, rows: Pair): string[] {
  const problems: string[] = [];
  const a = e.action;
  for (const side of sides) {
    const paths = rows[side];
    const heads = e.heads[side];
    const entries = paths.flatMap((r) => r.history);
    for (const id of heads) {
      const item = entries.find((x) => x.id === id);
      if (!item || item.action.kind === "finding" || item.action.kind === "recheck")
        problems.push("Unknown " + side + " coverage head " + id);
    }
    if (a.kind !== "assess") continue;
    const decisive = a.verdict !== "insufficient" && a.verdict !== "not applicable";
    const observed = new Set<string>();
    for (const o of a[side]) {
      const row = paths.find((r) => r.variant.id === o.variant);
      if (!row) {
        problems.push("Unmapped " + side + " path " + o.variant);
        continue;
      }
      if (o.observedOn > e.at.slice(0, 10)) problems.push("Observation after assessment");
      const review = row.history.find((item) => item.id === o.review)?.action;
      if (o.review && review?.kind !== "review")
        problems.push("Unknown " + side + " review " + o.review);
      if (o.source === "direct") {
        if (review?.kind !== "review" || review.outcome === "blocked") {
          problems.push("Direct observation needs an accessible review");
          continue;
        }
        const byId = new Map(row.history.map((item) => [item.id, item.action]));
        const pinned = heads.filter((id) => byId.has(id));
        const retained = retainedResults(byId, pinned);
        if (
          review.outcome === "verified" &&
          !retained.conflict &&
          retained.reviews.length === pinned.length &&
          retained.reviews.includes(review)
        )
          observed.add(o.variant);
      } else if (
        o.review &&
        (o.source !== "blocked" || review?.kind !== "review" || review.outcome !== "blocked")
      ) {
        problems.push("Only direct or blocked observations can link matching reviews");
      }
    }
    if (decisive && observed.size !== paths.length)
      problems.push("A verdict needs current verified direct evidence for each " + side + " path");
  }
  if (
    a.kind === "assess" &&
    a.verdict !== "insufficient" &&
    a.verdict !== "not applicable" &&
    a.equivalence !== "comparable"
  )
    problems.push("Use insufficient or not applicable for unmatched conditions");
  return problems;
}
function validateHistory(m: Mapping, rows: Pair, history: ComparisonEntry[]): string[] {
  const actions = new Map(history.map((e) => [e.id, e.action]));
  const problems = linkProblems(actions, links, "dimension");
  for (const e of history) {
    const a = e.action;
    const fail = (why: string) => problems.push(e.id + " — " + why);
    if (!jsonEqual(scopeOf(m), e.scope))
      fail("Mapping scope changed. Retire the old mapping and add a new ID.");
    validateEvidence(e, rows).forEach(fail);
    for (const id of a.replaces ?? []) {
      const prev = actions.get(id);
      if (prev?.kind !== a.kind) fail("Replace only the same action kind");
      else if (a.kind === "decide" && prev.kind === "decide" && prev.assessment !== a.assessment)
        fail("Decisions must concern the same assessment");
    }
    if (a.kind === "decide") {
      const prior = actions.get(a.assessment);
      if (prior?.kind !== "assess") fail("A decision needs an assessment");
      else if (
        prior.verdict === "insufficient" &&
        a.choice !== "investigate" &&
        a.choice !== "defer"
      )
        fail("Investigate or defer incomplete evidence");
      for (const id of a.findings ?? [])
        if (!rows.product.some((row) => row.findings.some((f) => f.id === id)))
          fail("Expected a mapped product finding");
    } else if (a.recheck) {
      const prior = actions.get(a.recheck);
      if (prior?.kind !== "decide" || !a.replaces?.includes(prior.assessment))
        fail("A recheck must link a decision and replace its assessment");
      else {
        const original = actions.get(prior.assessment);
        if (
          original?.kind === "assess" &&
          !a.product.some(
            (o) =>
              o.source === "direct" && !original.product.some((old) => old.review === o.review),
          )
        )
          fail("A decision recheck needs a new direct product review");
      }
    }
  }
  return problems;
}

function projectComparison(
  plan: ComparisonPlan,
  m: Mapping,
  dimension: string,
  rows: Pair,
  history: ComparisonEntry[],
  now: number,
): ComparisonRow {
  const replaced = new Set(history.flatMap((e) => e.action.replaces ?? []));
  const live = history.filter((e) => !replaced.has(e.id));
  const assessments = live.filter((e) => e.action.kind === "assess");
  const assessmentIds = assessments.map((e) => e.id);
  const decisions = live.filter(
    ({ action: a }) => a.kind === "decide" && assessmentIds.includes(a.assessment),
  );
  const reasons = new Set<string>();
  const heads = snapshot(rows);
  const votes = new Set<string>();
  const decisionsMade = new Set<string>();
  let incomplete = false;
  const age = m.maxAgeDays;
  for (const { action: a, heads: pinned } of assessments) {
    if (a.kind !== "assess") continue;
    votes.add(a.verdict);
    if (a.verdict === "insufficient") incomplete = true;
    for (const side of sides) {
      if (!jsonEqual(heads[side], pinned[side])) reasons.add(side + " evidence changed");
      if (age && a[side].some((o) => Date.parse(o.observedOn) + age * 86400000 <= now))
        reasons.add(side + " observation expired");
    }
  }
  for (const { action: a } of decisions) if (a.kind === "decide") decisionsMade.add(a.choice);
  const conflict = votes.size > 1 || decisionsMade.size > 1;
  let disputed = conflict;
  let stale = reasons.size > 0;
  for (const side of sides)
    for (const r of rows[side]) {
      if (r.conflict) {
        disputed = true;
        reasons.add(side + " reviews disagree on " + r.variant.id);
      }
      if (r.changed) {
        stale = true;
        reasons.add(side + " needs review on " + r.variant.id);
      }
    }
  const needsRevisit = reasons.size > 0;
  if (votes.size > 1) reasons.add("Assessments disagree");
  if (decisionsMade.size > 1) reasons.add("Decisions disagree");
  const disabled = inactive(plan, m, dimension);
  let evidenceState: ComparisonRow["evidenceState"] = "unassessed";
  let decisionState: ComparisonRow["decisionState"] = "unassessed";
  let state: ComparisonRow["state"] = "unassessed";
  if (assessments.length) {
    decisionState = decisions.length ? "recorded" : "pending";
    state = incomplete ? "incomplete" : decisions.length ? "decided" : "assessed";
    if (incomplete) evidenceState = "incomplete";
    else if (votes.size === 1 && votes.has("not applicable")) evidenceState = "not applicable";
    else evidenceState = "sufficient";
  }
  if (needsRevisit) state = "revisit";
  if (conflict) state = "conflict";
  return {
    mapping: m,
    dimension,
    state: disabled ?? state,
    evidenceState: disabled ? "inactive" : evidenceState,
    decisionState: disabled ? "inactive" : decisionState,
    disputed: !disabled && disputed,
    stale: !disabled && stale,
    needsRevisit: !disabled && needsRevisit,
    canDecide: !disabled && !needsRevisit && votes.size === 1,
    reasons: [...reasons],
    assessments: assessmentIds,
    decisions: decisions.map((e) => e.id),
    history,
  };
}

/** Project only paths explicitly selected by active mappings. Each path counts once per reference. */
function proportions(
  rows: ComparisonRow[],
  references: Record<string, Report>,
): ComparisonReport["coverage"] {
  return Object.fromEntries(
    Object.entries(references).map(([name, report]) => {
      const selected = new Set(
        rows
          .filter(
            (r) =>
              r.mapping.reference === name && r.state !== "retired" && r.state !== "overridden",
          )
          .flatMap((r) => r.mapping.paths),
      );
      const verified = report.rows.filter(
        (r) => selected.has(r.variant.id) && r.state === "verified",
      ).length;
      return [
        name,
        {
          verified,
          total: selected.size,
          percent: selected.size ? Math.round((verified * 100) / selected.size) : null,
        },
      ];
    }),
  );
}

export function compare(
  plan: ComparisonPlan,
  product: Report,
  references: Record<string, Report>,
  entries: ComparisonEntry[],
  now: number,
): Checked<ComparisonReport> {
  const rows: ComparisonRow[] = [];
  if (!distinct(entries.map((e) => e.id))) return invalid("Duplicate comparison record ID");
  const used = new Set<string>();
  for (const m of plan.mappings) {
    const paths = pair(m, product, references);
    if (!paths.ok) return paths;
    for (const dimension of m.dimensions) {
      const history = entries
        .filter((e) => e.mapping === m.id && e.dimension === dimension)
        .toSorted((a, b) => (a.at === b.at ? (a.id < b.id ? -1 : 1) : a.at < b.at ? -1 : 1));
      const problems = validateHistory(m, paths.value, history);
      if (problems.length) return invalid(...problems);
      for (const e of history) used.add(e.id);
      rows.push(projectComparison(plan, m, dimension, paths.value, history, now));
    }
  }
  for (const e of entries)
    if (!used.has(e.id)) return invalid(e.id + " links an unknown mapping or dimension");
  return ok({
    overall: summarize([
      ...product.rows,
      ...Object.values(references).flatMap((reference) => reference.rows),
    ]),
    references,
    rows,
    conflicts: rows.filter((r) => r.state === "conflict").length,
    revisit: rows.filter((r) => r.needsRevisit).length,
    coverage: proportions(rows, references),
  });
}
