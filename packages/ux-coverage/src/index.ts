import { jsonEqual } from "@keel-kit/base";
import { ok } from "@keel-kit/result";
import { z } from "zod";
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
  path,
  plainId,
  text,
} from "./validation.ts";

export * from "./comparison.ts";
export type { Summary, Totals } from "./summary.ts";
export { type Checked, type CoverageFailure, CoverageFailures, invalid } from "./validation.ts";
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
interface Display {
  label?: string | undefined;
  labels?: Record<string, string> | undefined;
}
export interface Catalogue extends Display {
  v: 1;
  journeys: { id: string; goal: string; area?: string | undefined }[];
  variants: Variant[];
}
/** Optional authoring shorthand. Record scopes always use the expanded variant. */
export interface CatalogueInput extends Omit<Catalogue, "variants"> {
  templates?: Omit<Variant, "device" | "retired">[] | undefined;
  variants: (Variant | (Pick<Variant, "id" | "device" | "retired"> & { template: string }))[];
}

const accessLevels = ["available", "limited", "blocked"] as const;
const priorities = ["high", "medium", "low"] as const;
type Priority = (typeof priorities)[number];
export type Action = { reviewer: string; summary: string } & (
  | { kind: "assign" | "change"; build: string }
  | {
      kind: "review";
      build: string;
      runtime: string;
      access?: (typeof accessLevels)[number] | undefined;
      taskResult?: "succeeded" | "failed" | undefined;
      outcome: (typeof OUTCOMES)[number];
      screens: string[];
      friction?: string[] | undefined;
      comparisons?: string[] | undefined;
      evidence?: string[] | undefined;
      replaces?: string[] | undefined;
    }
  | { kind: "resolve"; replaces: string[]; keep: string }
  | { kind: "finding"; review: string; priority?: Priority | undefined; issue?: string | undefined }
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
const templateSchema = variantSchema.omit({ device: true, retired: true });
const useTemplate = variantSchema
  .pick({ id: true, device: true, retired: true })
  .extend({ template: plainId });
const catalogue: z.ZodType<CatalogueInput> = z.strictObject({
  v: z.literal(1),
  label: text.optional(),
  labels: z.record(plainId, text).optional(),
  journeys: z.array(z.strictObject({ id: plainId, goal: text, area: text.optional() })).min(1),
  templates: z.array(templateSchema).optional(),
  variants: z
    .array(
      z.union([variantSchema, useTemplate], {
        error:
          "Expected a full variant or a template ID and device. Keep IDs plain and put display names in labels.",
      }),
    )
    .min(1),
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
    access: z.enum(accessLevels).optional(),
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
    priority: z.enum(priorities).optional(),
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
  priority: Priority | "unspecified";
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
  area: string | null;
  taskResult: NonNullable<Review["taskResult"]> | "unknown" | "disputed";
  access: NonNullable<Review["access"]> | "unknown" | "disputed";
  observation: "full" | "partial" | "none" | "disputed";
  changed: boolean;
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
export interface Report extends Summary {
  rows: CoverageRow[];
  label?: string | undefined;
  labels: Record<string, string>;
}

export function displayLabel(report: Display, id: string): string {
  return report.labels && Object.hasOwn(report.labels, id) ? (report.labels[id] ?? id) : id;
}

export function parseCatalogue(raw: unknown): Checked<Catalogue> {
  const c = parse(catalogue, raw, "catalogue");
  if (!c.ok) return c;
  const journeys = c.value.journeys.map((j) => j.id);
  if (!distinct(journeys) || !distinct(c.value.variants.map((v) => v.id)))
    return invalid("Duplicate journey or variant ID");
  const { templates = [], variants: definitions, ...metadata } = c.value;
  const byId = new Map(templates.map((t) => [t.id, t]));
  if (byId.size !== templates.length) return invalid("Duplicate template ID");
  const variants: Variant[] = [];
  for (const definition of definitions) {
    if ("template" in definition) {
      const { template, ...overrides } = definition;
      const base = byId.get(template);
      if (!base) return invalid(definition.id + " references unknown template " + template);
      variants.push({
        ...base,
        ...overrides,
        screens: [...base.screens],
        watch: base.watch?.slice(),
      });
    } else variants.push(definition);
  }
  for (const v of [...templates, ...variants])
    if (!journeys.includes(v.journey))
      return invalid(v.id + " references unknown journey " + v.journey);
  for (const j of journeys)
    if (!variants.some((v) => v.journey === j)) return invalid(j + " needs a variant");
  return ok({ ...metadata, variants });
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
  const byId = new Map(history.map((e) => [e.id, e.action]));
  const problems = linkProblems(byId, references, "variant");
  for (const e of history) {
    const a = e.action;
    const fail = (why: string) => problems.push(e.id + " — " + why);
    if (!jsonEqual(e.scope, scopeOf(v)))
      fail("Scope changed. Retire the variant and assign a new ID.");
    if (a.kind === "review") {
      if (a.outcome === "verified" && a.access === "blocked")
        fail("Blocked access cannot verify the journey");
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

function project(
  variant: Variant,
  journey: Catalogue["journeys"][number],
  history: Entry[],
): CoverageRow {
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
      priority: action.priority ?? "unspecified",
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
  const headIds = heads.map((e) => e.id);
  const { fields, conflict, reviews } = retainedResults(byId, headIds);
  const changed = heads.some((e) => e.action.kind === "change");
  let state: State = reviews[0]?.outcome ?? "unassessed";
  if (heads.some((e) => e.action.kind === "assign")) state = "in review";
  if (conflict || changed) state = "revisit";
  const builds = [
    ...new Set(history.flatMap((e) => ("build" in e.action ? [e.action.build] : []))),
  ];
  const openFindings = findings.filter((f) => f.open).length;
  const conflicts = Number(conflict) + findings.filter((f) => f.conflict).length;
  return {
    variant,
    goal: journey.goal,
    area: journey.area ?? null,
    ...fields,
    changed,
    state,
    conflict,
    heads: headIds,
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
  const journeys = new Map(c.value.journeys.map((j) => [j.id, j]));
  for (const v of c.value.variants) {
    const history = grouped.get(v.id) ?? [];
    history.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : 1));
    const problems = validate(v, history);
    if (problems.length) return invalid(...problems);
    const journey = journeys.get(v.journey);
    if (!journey) return invalid("Unknown journey " + v.journey);
    rows.push(project(v, journey, history));
  }
  return ok(reportFor(rows, c.value));
}

export function reportFor(rows: CoverageRow[], display: Display = {}): Report {
  return { rows, label: display.label, labels: display.labels ?? {}, ...summarize(rows) };
}
