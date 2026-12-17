import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  type Clock,
  errorCode,
  type IdSource,
  isPlainName,
  isSafeRelativePath,
  systemClock,
  systemIds,
} from "@keel-kit/base";
import { createFileAtomicSync } from "@keel-kit/file-store";
import { err, ok } from "@keel-kit/result";
import {
  type ComparisonEntry,
  type ComparisonPlan,
  type ComparisonReport,
  compare,
  parseComparison,
  parsePlan,
  prepareComparison,
} from "./comparison.ts";
import {
  type Catalogue,
  type Checked,
  CoverageFailures,
  coverage,
  type Entry,
  invalid,
  parseCatalogue,
  parseEntry,
  type Report,
  scopeOf,
} from "./index.ts";

export const DEFAULT_DIRECTORY: string = "docs/ux";
const CATALOGUE = "catalogue.json";
const RECORDS = "records";
const PLAN = "comparisons.json";
const COMPARISONS = "comparisons";
const exampleVariant = "search-reader-desktop";
const sample: Catalogue = {
  v: 1,
  journeys: [{ id: "search", goal: "Find a saved item and open it" }],
  variants: [
    {
      id: exampleVariant,
      journey: "search",
      role: "reader",
      device: "desktop",
      screens: ["library", "details"],
      watch: ["src/library"],
    },
  ],
};
const samplePlan: ComparisonPlan = {
  v: 1,
  mappings: [
    {
      id: "find",
      goal: "Open a saved item",
      area: "library",
      level: "journey",
      variants: [exampleVariant],
      reference: "sample",
      paths: [exampleVariant],
      dimensions: ["continuity"],
    },
  ],
};
interface Snapshot {
  catalogue: Catalogue;
  records: Entry[];
  report: Report;
}
interface ComparisonData {
  plan: ComparisonPlan;
  references: Record<string, Report>;
  entries: ComparisonEntry[];
}
export interface ProjectReport extends Report {
  comparisons?: ComparisonReport;
}
export interface AppendOptions {
  dir?: string;
  clock?: Pick<Clock, "now">;
  ids?: IdSource;
}

function io(path: string, cause: unknown): Checked<never> {
  const code = errorCode(cause) ?? "unknown";
  return err(CoverageFailures.make("io", path + " — " + code, { path, code }, cause));
}

export function referenceDirectory(dir: string, id: string): Checked<string> {
  if (!isSafeRelativePath(dir)) return invalid("Expected a project-relative directory");
  if (!isPlainName(id)) return invalid("Expected a plain reference ID");
  return ok(dir + "/references/" + id);
}

// Refuse links in both the directory chain and the final record. Evidence is never opened.
function checkedPath(root: string, path: string): Checked<string> {
  if (!isSafeRelativePath(path)) return invalid("Expected a project-relative directory");
  let dir = resolve(root);
  for (const name of path.split("/")) {
    dir = join(dir, name);
    if (lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink())
      return invalid("Refusing symbolic link in " + path);
  }
  return ok(dir);
}
function decode(file: string): Checked<unknown> {
  try {
    if (!lstatSync(file).isFile()) return invalid("Expected a regular file: " + file);
    return ok(JSON.parse(readFileSync(file, "utf8")));
  } catch (e) {
    return e instanceof SyntaxError ? invalid(file + " — invalid JSON") : io(file, e);
  }
}
function recordName(e: { id: string }): string {
  return e.id + "-" + createHash("sha256").update(JSON.stringify(e)).digest("hex") + ".json";
}
function create(root: string, path: string, data: unknown): Checked<void> {
  try {
    const file = checkedPath(root, path);
    if (!file.ok) return file;
    const saved = createFileAtomicSync(file.value, JSON.stringify(data, null, 2) + "\n", {
      fsync: true,
    });
    if (!saved.ok) return io(file.value, saved.error);
    if (saved.value === "exists")
      return err(
        CoverageFailures.make("exists", "Already exists: " + file.value, { path: file.value }),
      );
    return ok();
  } catch (e) {
    return io(path, e);
  }
}
function readRecords<T extends { id: string }>(
  root: string,
  path: string,
  parse: (raw: unknown) => Checked<T>,
  pattern = /\.json$/,
): Checked<T[]> {
  const store = checkedPath(root, path);
  if (!store.ok) return store;
  const records: T[] = [];
  if (!lstatSync(store.value, { throwIfNoEntry: false })) return ok(records);
  for (const name of readdirSync(store.value)) {
    if (!pattern.test(name)) continue;
    const data = decode(join(store.value, name));
    if (!data.ok) return data;
    const entry = parse(data.value);
    if (!entry.ok) return invalid(name + " — " + entry.error.message);
    if (recordName(entry.value) !== name)
      return invalid(name + " — record changed or renamed. Restore it and append a correction.");
    records.push(entry.value);
  }
  return ok(records);
}
function append<T extends { id: string }>(root: string, path: string, entry: T): Checked<T> {
  const saved = create(root, path + "/" + recordName(entry), entry);
  return saved.ok ? ok(entry) : saved;
}
function stamp(options: AppendOptions, now = (options.clock ?? systemClock).now()) {
  return { id: (options.ids ?? systemIds).next(), at: new Date(now).toISOString() };
}

export function initialize(root: string, dir: string = DEFAULT_DIRECTORY): Checked<void> {
  return create(root, dir + "/" + CATALOGUE, sample);
}
export function initializeComparisons(
  root: string,
  dir: string = DEFAULT_DIRECTORY,
): Checked<void> {
  return create(root, dir + "/" + PLAN, samplePlan);
}
function snapshot(root: string, dir: string): Checked<Snapshot> {
  try {
    const file = checkedPath(root, dir + "/" + CATALOGUE);
    if (!file.ok) return file;
    const raw = decode(file.value);
    if (!raw.ok) return raw;
    const c = parseCatalogue(raw.value);
    if (!c.ok) return c;
    const records = readRecords(root, dir + "/" + RECORDS, parseEntry);
    if (!records.ok) return records;
    const report = coverage(c.value, records.value);
    return report.ok
      ? ok({ catalogue: c.value, records: records.value, report: report.value })
      : report;
  } catch (e) {
    return io(dir, e);
  }
}

export function readCoverage(root: string, dir: string = DEFAULT_DIRECTORY): Checked<Report> {
  const result = snapshot(root, dir);
  return result.ok ? ok(result.value.report) : result;
}
export function appendRecord(
  root: string,
  variant: string,
  action: unknown,
  options: AppendOptions = {},
): Checked<Entry> {
  const dir = options.dir ?? DEFAULT_DIRECTORY;
  const r = snapshot(root, dir);
  if (!r.ok) return r;
  const target = r.value.catalogue.variants.find((v) => v.id === variant);
  if (!target || target.retired) return invalid("Expected an active variant: " + variant);
  const entry = parseEntry({
    v: 1,
    ...stamp(options),
    scope: scopeOf(target),
    action,
  });
  if (!entry.ok) return entry;
  const checked = coverage(r.value.catalogue, [...r.value.records, entry.value]);
  if (!checked.ok) return checked;
  return append(root, dir + "/" + RECORDS, entry.value);
}

function comparisonData(root: string, dir: string): Checked<ComparisonData | undefined> {
  try {
    const file = checkedPath(root, dir + "/" + PLAN);
    if (!file.ok) return file;
    // Without a plan, look only for orphaned records. Other project files may live here.
    const hasPlan = lstatSync(file.value, { throwIfNoEntry: false });
    const entries = readRecords(
      root,
      dir + "/" + COMPARISONS,
      parseComparison,
      hasPlan ? undefined : /-[a-f0-9]{64}\.json$/,
    );
    if (!entries.ok) return entries;
    if (!hasPlan)
      return entries.value.length
        ? invalid("Found comparison records. Restore " + dir + "/" + PLAN + " to read them.")
        : ok(undefined);
    const raw = decode(file.value);
    if (!raw.ok) return raw;
    const plan = parsePlan(raw.value);
    if (!plan.ok) return plan;
    const references = new Map<string, Report>();
    for (const { reference } of plan.value.mappings) {
      if (references.has(reference)) continue;
      const path = referenceDirectory(dir, reference);
      if (!path.ok) return path;
      // A reference contributes only its own catalogue and coverage records.
      const report = readCoverage(root, path.value);
      if (!report.ok)
        return report.error.kind === "invalid"
          ? invalid("Reference " + reference + " — " + report.error.message)
          : report;
      references.set(reference, report.value);
    }
    return ok({
      plan: plan.value,
      references: Object.fromEntries(references),
      entries: entries.value,
    });
  } catch (e) {
    return io(dir, e);
  }
}

export function readProject(
  root: string,
  dir: string = DEFAULT_DIRECTORY,
  clock: Pick<Clock, "now"> = systemClock,
): Checked<ProjectReport> {
  const product = readCoverage(root, dir);
  if (!product.ok) return product;
  const data = comparisonData(root, dir);
  if (!data.ok) return data;
  if (!data.value) return product;
  const { plan, references, entries } = data.value;
  const comparisons = compare(plan, product.value, references, entries, clock.now());
  return comparisons.ok ? ok({ ...product.value, comparisons: comparisons.value }) : comparisons;
}

export function appendComparison(
  root: string,
  mapping: string,
  dimension: string,
  action: unknown,
  options: AppendOptions = {},
): Checked<ComparisonEntry> {
  const dir = options.dir ?? DEFAULT_DIRECTORY;
  const product = readCoverage(root, dir);
  if (!product.ok) return product;
  const data = comparisonData(root, dir);
  if (!data.ok) return data;
  if (!data.value) return invalid("Run init-comparisons and edit " + dir + "/" + PLAN + " first.");
  const { plan, references, entries } = data.value;
  const now = (options.clock ?? systemClock).now();
  const entry = prepareComparison(plan, product.value, references, {
    ...stamp(options, now),
    mapping,
    dimension,
    action,
  });
  if (!entry.ok) return entry;
  const checked = compare(plan, product.value, references, [...entries, entry.value], now);
  if (!checked.ok) return checked;
  // Gate only new writes. A later review or a concurrent merge must never invalidate history.
  const decision = entry.value.action;
  if (decision.kind === "decide") {
    const row = checked.value.rows.find(
      (r) => r.mapping.id === mapping && r.dimension === dimension,
    );
    if (!row?.canDecide || !row.assessments.includes(decision.assessment))
      return invalid(
        "Decide on a current assessment. Reassess changed evidence or resolve competing assessments first.",
      );
  }
  return append(root, dir + "/" + COMPARISONS, entry.value);
}
