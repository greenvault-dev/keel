import { jsonEqual } from "@keel-kit/base";
import { ok } from "@keel-kit/result";
import { z } from "zod";
import {
  type ComparisonEntry,
  type ComparisonPlan,
  compare,
  parseComparison,
  prepareComparison,
} from "./comparison.ts";
import {
  type Catalogue,
  type Checked,
  coverage,
  type Entry,
  invalid,
  parseEntry,
  type Report,
  scopeOf,
} from "./index.ts";
import { parse, plainId } from "./validation.ts";

export interface Snapshot {
  catalogue: Catalogue;
  records: Entry[];
  report: Report;
}
export interface ComparisonData {
  plan: ComparisonPlan;
  references: Map<string, Snapshot>;
  entries: ComparisonEntry[];
}

export function reports(data: ComparisonData): Record<string, Report> {
  return Object.fromEntries([...data.references].map(([key, value]) => [key, value.report]));
}

// Single appends and batch items use the same write gates. Only advance the in-memory
// snapshot when the new record is valid, including all links to earlier entries.
interface Draft {
  id: string;
  at: string;
  action: unknown;
}
export function stageRecord(state: Snapshot, draft: Draft & { variant: string }): Checked<Entry> {
  const { variant, ...fields } = draft;
  const target = state.catalogue.variants.find((v) => v.id === variant);
  if (!target || target.retired) return invalid("Expected an active variant: " + variant);
  const entry = parseEntry({ v: 1, ...fields, scope: scopeOf(target) });
  if (!entry.ok) return entry;
  const checked = coverage(state.catalogue, [...state.records, entry.value]);
  if (!checked.ok) return checked;
  state.records.push(entry.value);
  state.report = checked.value;
  return entry;
}

export function stageComparison(
  product: Report,
  data: ComparisonData,
  draft: Draft & { mapping: string; dimension: string },
  now: number,
): Checked<ComparisonEntry> {
  const { plan, entries } = data;
  const references = reports(data);
  const entry = prepareComparison(plan, product, references, draft);
  if (!entry.ok) return entry;
  const checked = compare(plan, product, references, [...entries, entry.value], now);
  if (!checked.ok) return checked;
  // Gate only new writes. A later review or a concurrent merge must never invalidate history.
  const decision = entry.value.action;
  if (decision.kind === "decide") {
    const row = checked.value.rows.find(
      (r) => r.mapping.id === draft.mapping && r.dimension === draft.dimension,
    );
    if (!row?.canDecide || !row.assessments.includes(decision.assessment))
      return invalid(
        "Decide on a current assessment. Reassess changed evidence or resolve competing assessments first.",
      );
  }
  entries.push(entry.value);
  return entry;
}

const itemFields = {
  key: plainId,
  at: z.iso.datetime().optional(),
  action: z.record(z.string(), z.unknown()),
};
const batch = z.strictObject({
  v: z.literal(1),
  id: plainId,
  at: z.iso.datetime(),
  items: z
    .array(
      z.union([
        z.strictObject({ ...itemFields, variant: plainId, reference: plainId.optional() }),
        z.strictObject({ ...itemFields, mapping: plainId, dimension: plainId }),
      ]),
    )
    .min(1),
});
type Item = z.infer<typeof batch>["items"][number];

export interface BatchReceipt {
  dryRun: boolean;
  added: number;
  skipped: number;
  ids: Record<string, string>;
}
interface Target {
  reference?: string | undefined;
  entry: Entry | ComparisonEntry;
}

// Resolve only record links. Other strings (including summaries, paths and labels)
// remain literal. Require earlier keys so an interrupted batch has no dangling links.
function resolveLinks(action: Item["action"], ids: Map<string, string>): Checked<Item["action"]> {
  const unresolved = new Set<string>();
  function link(value: unknown): unknown {
    if (typeof value !== "string" || !value.startsWith("$")) return value;
    const matched = ids.get(value.slice(1));
    if (!matched) unresolved.add(value);
    return matched;
  }
  const result = { ...action };
  for (const key of ["review", "finding", "keep", "assessment", "recheck"]) {
    if (Object.hasOwn(result, key)) result[key] = link(result[key]);
  }
  for (const key of ["replaces", "findings"]) {
    const list = result[key];
    if (Array.isArray(list)) result[key] = list.map(link);
  }
  for (const key of ["product", "reference"]) {
    const list = result[key];
    if (Array.isArray(list))
      result[key] = list.map((o: unknown) =>
        o && typeof o === "object" && !Array.isArray(o) && "review" in o
          ? { ...o, review: link(o.review) }
          : o,
      );
  }
  return unresolved.size
    ? invalid("Expected earlier batch keys for " + [...unresolved].join(", "))
    : ok(result);
}

// Retry against the original pinned heads. Fresh heads could silently change the
// meaning of a decision or cause an already accepted import to fail after a recheck.
function matches(previous: Target, item: Item, draft: Draft): boolean {
  const { entry, reference } = previous;
  if (entry.at !== draft.at) return false;
  if ("mapping" in entry) {
    if (
      !("mapping" in item) ||
      item.mapping !== entry.mapping ||
      item.dimension !== entry.dimension
    )
      return false;
    const parsed = parseComparison({ ...entry, action: draft.action });
    return parsed.ok && jsonEqual(parsed.value, entry);
  }
  if (!("variant" in item) || item.variant !== entry.scope.id || item.reference !== reference)
    return false;
  const parsed = parseEntry({ ...entry, action: draft.action });
  return parsed.ok && jsonEqual(parsed.value, entry);
}

export function planBatch(
  raw: unknown,
  product: Snapshot,
  data: ComparisonData | undefined,
  now: number,
  makeId: (batch: string, key: string) => string,
): Checked<{ pending: Target[]; ids: Record<string, string> }> {
  const parsed = parse(batch, raw, "batch");
  if (!parsed.ok) return parsed;
  const ids = new Map<string, string>();
  const pending: Target[] = [];
  const existing = new Map<string, Target | null>();
  function remember(target: Target) {
    const id = target.entry.id;
    existing.set(id, existing.has(id) ? null : target);
  }
  for (const entry of product.records) remember({ entry });
  for (const [reference, state] of data?.references ?? [])
    for (const entry of state.records) remember({ reference, entry });
  for (const entry of data?.entries ?? []) remember({ entry });

  for (const item of parsed.value.items) {
    const { key } = item;
    if (ids.has(key)) return invalid("Duplicate batch key " + key);
    const id = makeId(parsed.value.id, key);
    const linked = resolveLinks(item.action, ids);
    if (!linked.ok) return invalid(key + " — " + linked.error.message);
    const draft = { id, at: item.at ?? parsed.value.at, action: linked.value };
    const previous = existing.get(id);
    if (previous !== undefined) {
      if (!previous || !matches(previous, item, draft))
        return invalid(
          key +
            " — record ID already used. Keep the original and append a correction with a new key.",
        );
    } else if ("variant" in item) {
      const { variant, reference } = item;
      const state = reference ? data?.references.get(reference) : product;
      if (!state) return invalid(key + " — expected a reference in the comparison plan");
      const entry = stageRecord(state, { ...draft, variant });
      if (!entry.ok) return invalid(key + " — " + entry.error.message);
      pending.push({ reference, entry: entry.value });
    } else {
      if (!data) return invalid(key + " — expected a comparison plan");
      const entry = stageComparison(
        product.report,
        data,
        { ...draft, mapping: item.mapping, dimension: item.dimension },
        now,
      );
      if (!entry.ok) return invalid(key + " — " + entry.error.message);
      pending.push({ entry: entry.value });
    }
    ids.set(key, id);
  }
  return ok({ pending, ids: Object.fromEntries(ids) });
}
