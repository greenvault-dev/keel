import { isPlainName, isSafeRelativePath, jsonEqual } from "@keel-kit/base";
import {
  defineFailures,
  err,
  type FailureOf,
  type Failures,
  ok,
  type Result,
} from "@keel-kit/result";
import { z } from "zod";

export const OUTCOMES: readonly ["verified", "partial", "blocked"] = [
  "verified",
  "partial",
  "blocked",
];
export const STATES: readonly ["unassessed", "in review", ...typeof OUTCOMES, "revisit"] = [
  "unassessed",
  "in review",
  ...OUTCOMES,
  "revisit",
];
export type State = (typeof STATES)[number];

export interface Scope {
  id: string;
  journey: string;
  role: string;
  device: string;
  screens: string[];
}
export interface Variant extends Scope {
  watch?: string[] | undefined;
  retired?: boolean | undefined;
}
export interface Catalogue {
  v: 1;
  journeys: { id: string; goal: string }[];
  variants: Variant[];
}
export type Action = { reviewer: string; summary: string } & (
  | { kind: "assign" | "change"; build: string }
  | {
      kind: "review";
      build: string;
      runtime: string;
      taskResult?: "succeeded" | "failed" | undefined;
      outcome: (typeof OUTCOMES)[number];
      screens: string[];
      friction?: string[] | undefined;
      comparisons?: string[] | undefined;
      evidence?: string[] | undefined;
      replaces?: string[] | undefined;
    }
  | { kind: "resolve"; replaces: string[]; keep: string }
  | { kind: "finding"; review: string; issue?: string | undefined }
  | {
      kind: "recheck";
      review: string;
      finding: string;
      outcome: "open" | "fixed";
      replaces: string[];
      issue?: string | undefined;
    }
);
export interface Entry {
  v: 1;
  id: string;
  at: string;
  scope: Scope;
  action: Action;
}
export function scopeOf({ id, journey, role, device, screens }: Variant): Scope {
  return { id, journey, role, device, screens };
}
const plainId = z.string().refine((s) => isPlainName(s), "Expected a stable, plain ID");
const text = z.string().trim().min(1);
const path = z.string().refine(isSafeRelativePath, "Expected a project-relative path");
const link = z
  .url({ protocol: /^https$/, normalize: true })
  .refine((value) => !/^https:\/\/[^/]*@/i.test(value), "Credentials are not allowed");
const distinct = (items: string[]) => new Set(items).size === items.length;
const ids = z.array(plainId).refine(distinct, "Duplicate ID");
const evidence = z.array(z.union([link, path.refine((s) => !s.includes(":"))]));
const scope = z.strictObject({
  id: plainId,
  journey: plainId,
  role: plainId,
  device: plainId,
  screens: ids.min(1),
});
const variantSchema = scope.extend({
  watch: z.array(path).optional(),
  retired: z.boolean().optional(),
});
const catalogue: z.ZodType<Catalogue> = z.strictObject({
  v: z.literal(1),
  journeys: z.array(z.strictObject({ id: plainId, goal: text })).min(1),
  variants: z.array(variantSchema).min(1),
});
const common = { reviewer: plainId, summary: text };
const parents = ids.optional();
const actions = z.discriminatedUnion("kind", [
  z.strictObject({ ...common, kind: z.literal("assign"), build: text }),
  z.strictObject({ ...common, kind: z.literal("change"), build: text }),
  z.strictObject({
    ...common,
    kind: z.literal("review"),
    build: text,
    runtime: text,
    taskResult: z.enum(["succeeded", "failed"]).optional(),
    outcome: z.enum(OUTCOMES),
    screens: ids,
    friction: z.array(text).optional(),
    comparisons: z.array(text).optional(),
    evidence: evidence.optional(),
    replaces: parents,
  }),
  z.strictObject({ ...common, kind: z.literal("resolve"), replaces: ids.min(2), keep: plainId }),
  z.strictObject({
    ...common,
    kind: z.literal("finding"),
    review: plainId,
    issue: link.optional(),
  }),
  z.strictObject({
    ...common,
    kind: z.literal("recheck"),
    review: plainId,
    finding: plainId,
    outcome: z.enum(["open", "fixed"]),
    replaces: ids.min(1),
    issue: link.optional(),
  }),
]);
const entry: z.ZodType<Entry> = z.strictObject({
  v: z.literal(1),
  id: plainId,
  at: z.iso.datetime(),
  scope,
  action: actions,
});
export type Review = Extract<Action, { kind: "review" }>;
export interface Finding {
  id: string;
  summary: string;
  open: boolean;
  conflict: boolean;
  heads: string[];
  issues: string[];
}
export interface CoverageRow {
  variant: Variant;
  goal: string;
  state: State;
  conflict: boolean;
  reviewHeads: string[];
  heads: string[];
  findings: Finding[];
  openFindings: number;
  conflicts: number;
  builds: string[];
  history: Entry[];
}
export interface Report {
  rows: CoverageRow[];
  counts: Record<State, number>;
  openFindings: number;
  conflicts: number;
}
export const CoverageFailures: Failures<{
  invalid: { problems: string[] };
  io: { path: string; code: string };
  exists: { path: string };
}> = defineFailures({
  invalid: z.object({ problems: z.array(z.string()) }),
  io: z.object({ path: z.string(), code: z.string() }),
  exists: z.object({ path: z.string() }),
});
export type CoverageFailure = FailureOf<typeof CoverageFailures>;
export type Checked<T> = Result<T, CoverageFailure>;

export function invalid(...problems: string[]): Checked<never> {
  return err(CoverageFailures.make("invalid", problems.join("\n"), { problems }));
}
function parse<T>(schema: z.ZodType<T>, raw: unknown, label: string): Checked<T> {
  const r = schema.safeParse(raw);
  return r.success
    ? ok(r.data)
    : invalid(...r.error.issues.map((i) => [label, ...i.path].join(".") + " — " + i.message));
}
export function parseCatalogue(raw: unknown): Checked<Catalogue> {
  const c = parse(catalogue, raw, "catalogue");
  if (!c.ok) return c;
  const journeys = c.value.journeys.map((j) => j.id);
  if (!distinct(journeys) || !distinct(c.value.variants.map((v) => v.id)))
    return invalid("Duplicate journey or variant ID");
  for (const v of c.value.variants)
    if (!journeys.includes(v.journey))
      return invalid(v.id + " references unknown journey " + v.journey);
  for (const j of journeys)
    if (!c.value.variants.some((v) => v.journey === j)) return invalid(j + " needs a variant");
  return c;
}
export function parseEntry(raw: unknown): Checked<Entry> {
  return parse(entry, raw, "record");
}
export function matchesChange(v: Variant, files: readonly string[]): boolean {
  return (
    v.watch?.some((root) => files.some((f) => f === root || f.startsWith(root + "/"))) ?? false
  );
}

function references(a: Action): string[] {
  switch (a.kind) {
    case "review":
      return a.replaces ?? [];
    case "resolve":
      return a.replaces;
    case "finding":
      return [a.review];
    case "recheck":
      return [a.review, a.finding, ...a.replaces];
    default:
      return [];
  }
}

// A link is causal. Neither wall clocks nor the order of two merges determine which evidence survives.
function validate(v: Variant, history: Entry[]): string[] {
  const problems: string[] = [];
  const byId = new Map(history.map((e) => [e.id, e.action]));
  const done = new Set<string>();
  const visiting = new Set<string>();
  function visit(key: string): void {
    if (done.has(key)) return;
    if (visiting.has(key)) {
      problems.push("Cycle at " + key);
      return;
    }
    const a = byId.get(key);
    if (!a) return;
    visiting.add(key);
    for (const ref of references(a)) {
      if (!byId.has(ref)) problems.push(key + " has missing or cross-variant link " + ref);
      else visit(ref);
    }
    visiting.delete(key);
    done.add(key);
  }
  for (const e of history) {
    const a = e.action;
    const fail = (why: string) => problems.push(e.id + " — " + why);
    visit(e.id);
    if (!jsonEqual(e.scope, scopeOf(v)))
      fail("Scope changed. Retire the variant and assign a new ID.");
    if (a.kind === "review") {
      if (a.screens.some((s) => !v.screens.includes(s))) fail("Screen outside variant");
      if (a.outcome === "verified" && a.screens.length !== v.screens.length)
        fail("Verification requires the whole journey");
      for (const ref of a.replaces ?? []) {
        const previous = byId.get(ref);
        if (previous?.kind === "finding" || previous?.kind === "recheck")
          fail("Use a finding recheck");
      }
    }
    if (a.kind === "resolve") {
      if (!a.replaces.includes(a.keep)) fail("Choose a review from the competing records");
      for (const ref of a.replaces) {
        const prior = byId.get(ref);
        if (prior?.kind !== "review" && prior?.kind !== "resolve")
          fail("Only competing reviews can be resolved");
      }
    }
    if (a.kind === "finding" || a.kind === "recheck") {
      const review = byId.get(a.review);
      if (review?.kind !== "review") fail("Expected a review link");
      if (a.kind === "recheck") {
        const original = byId.get(a.finding);
        if (original?.kind !== "finding" || original.review === a.review)
          fail("Recheck must link a finding and a different review");
        if (a.outcome === "fixed" && review?.kind === "review" && review.outcome === "blocked")
          fail("A blocked review cannot verify a fix");
        for (const ref of a.replaces) {
          const prior = byId.get(ref);
          if (ref !== a.finding && (prior?.kind !== "recheck" || prior.finding !== a.finding))
            fail("Expected an earlier state of the same finding");
        }
      }
    }
  }
  return problems;
}

function project(variant: Variant, goal: string, history: Entry[]): CoverageRow {
  const byId = new Map(history.map((e) => [e.id, e.action]));
  const replaced = new Set(
    history.flatMap(({ action: a }) => ("replaces" in a ? (a.replaces ?? []) : [])),
  );
  const live = history.filter((e) => !replaced.has(e.id));
  const findings: Finding[] = [];
  for (const { id, action } of history) {
    if (action.kind !== "finding") continue;
    const related = history.filter(
      (e) => e.id === id || (e.action.kind === "recheck" && e.action.finding === id),
    );
    const heads = related.filter((e) => !replaced.has(e.id));
    const states = new Set(
      heads.map((e) => (e.action.kind === "recheck" ? e.action.outcome : "open")),
    );
    findings.push({
      id,
      summary: action.summary,
      heads: heads.map((e) => e.id),
      conflict: states.size > 1,
      open: states.has("open"),
      issues: [
        ...new Set(related.flatMap(({ action: a }) => ("issue" in a && a.issue ? [a.issue] : []))),
      ],
    });
  }
  const heads = live.filter((e) => e.action.kind !== "finding" && e.action.kind !== "recheck");
  const reviewHeads: string[] = [];
  const results = new Set<Review["taskResult"]>();
  const outcomes = new Set<Review["outcome"]>();
  for (const e of heads) {
    let a: Action | undefined = e.action;
    while (a?.kind === "resolve") a = byId.get(a.keep);
    if (a?.kind === "review") {
      reviewHeads.push(e.id);
      outcomes.add(a.outcome);
      if (a.taskResult) results.add(a.taskResult);
    }
  }
  const conflict = outcomes.size > 1 || results.size > 1;
  let state: State = outcomes.values().next().value ?? "unassessed";
  if (heads.some((e) => e.action.kind === "assign")) state = "in review";
  if (conflict || heads.some((e) => e.action.kind === "change")) state = "revisit";
  const builds = [
    ...new Set(history.flatMap((e) => ("build" in e.action ? [e.action.build] : []))),
  ];
  const openFindings = findings.filter((f) => f.open).length;
  const conflicts = Number(conflict) + findings.filter((f) => f.conflict).length;
  return {
    variant,
    goal,
    state,
    conflict,
    reviewHeads,
    heads: heads.map((e) => e.id),
    findings,
    history,
    builds,
    openFindings,
    conflicts,
  };
}

export function coverage(raw: unknown, records: readonly unknown[]): Checked<Report> {
  const c = parseCatalogue(raw);
  if (!c.ok) return c;
  const grouped = new Map(c.value.variants.map((v) => [v.id, [] as Entry[]]));
  const seen = new Set<string>();
  for (const rawEntry of records) {
    const r = parseEntry(rawEntry);
    if (!r.ok) return r;
    const e = r.value;
    if (seen.has(e.id)) return invalid("Duplicate record " + e.id);
    seen.add(e.id);
    const history = grouped.get(e.scope.id);
    if (!history) return invalid(e.id + " references unknown variant " + e.scope.id);
    history.push(e);
  }
  const rows: CoverageRow[] = [];
  for (const v of c.value.variants) {
    const history = grouped.get(v.id) ?? [];
    history.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : 1));
    const problems = validate(v, history);
    if (problems.length) return invalid(...problems);
    const row = project(
      v,
      c.value.journeys.find((j) => j.id === v.journey)?.goal ?? v.journey,
      history,
    );
    rows.push(row);
  }
  return ok(reportFor(rows));
}

export function reportFor(rows: CoverageRow[]): Report {
  const counts: Record<State, number> = {
    unassessed: 0,
    "in review": 0,
    partial: 0,
    blocked: 0,
    verified: 0,
    revisit: 0,
  };
  let openFindings = 0,
    conflicts = 0;
  for (const row of rows) {
    if (!row.variant.retired) counts[row.state]++;
    openFindings += row.openFindings;
    conflicts += row.conflicts;
  }
  return { rows, counts, openFindings, conflicts };
}
