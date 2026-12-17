import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  type Clock,
  errorCode,
  type IdSource,
  isSafeRelativePath,
  systemClock,
  systemIds,
} from "@keel-kit/base";
import { createFileAtomicSync } from "@keel-kit/file-store";
import { err, ok } from "@keel-kit/result";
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
const sample: Catalogue = {
  v: 1,
  journeys: [{ id: "search", goal: "Find a saved item and open it" }],
  variants: [
    {
      id: "search-reader-desktop",
      journey: "search",
      role: "reader",
      device: "desktop",
      screens: ["library", "details"],
      watch: ["src/library"],
    },
  ],
};
interface Snapshot {
  catalogue: Catalogue;
  records: Entry[];
  report: Report;
}

function io(path: string, cause: unknown): Checked<never> {
  const code = errorCode(cause) ?? "unknown";
  return err(CoverageFailures.make("io", path + " — " + code, { path, code }, cause));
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
    return ok(JSON.parse(readFileSync(file, "utf8")));
  } catch (e) {
    return e instanceof SyntaxError ? invalid(file + " — invalid JSON") : io(file, e);
  }
}
function recordName(e: Entry): string {
  return e.id + "-" + createHash("sha256").update(JSON.stringify(e)).digest("hex") + ".json";
}
function create(file: string, data: unknown): Checked<void> {
  const saved = createFileAtomicSync(file, JSON.stringify(data, null, 2) + "\n", { fsync: true });
  if (!saved.ok) return io(file, saved.error);
  if (saved.value === "exists")
    return err(CoverageFailures.make("exists", "Already exists: " + file, { path: file }));
  return ok();
}

export function initialize(root: string, dir: string = DEFAULT_DIRECTORY): Checked<void> {
  try {
    const path = checkedPath(root, dir + "/" + CATALOGUE);
    return path.ok ? create(path.value, sample) : path;
  } catch (e) {
    return io(dir, e);
  }
}
function snapshot(root: string, dir: string): Checked<Snapshot> {
  try {
    const file = checkedPath(root, dir + "/" + CATALOGUE);
    if (!file.ok) return file;
    const raw = decode(file.value);
    if (!raw.ok) return raw;
    const c = parseCatalogue(raw.value);
    if (!c.ok) return c;
    const store = checkedPath(root, dir + "/" + RECORDS);
    if (!store.ok) return store;
    const records: Entry[] = [];
    if (lstatSync(store.value, { throwIfNoEntry: false })) {
      for (const item of readdirSync(store.value, { withFileTypes: true })) {
        if (!item.name.endsWith(".json")) continue;
        if (!item.isFile()) return invalid("Expected a regular record file: " + item.name);
        const data = decode(join(store.value, item.name));
        if (!data.ok) return data;
        const entry = parseEntry(data.value);
        if (!entry.ok) return invalid(item.name + " — " + entry.error.message);
        if (recordName(entry.value) !== item.name)
          return invalid(
            item.name + " — record changed or renamed. Restore it and append a correction.",
          );
        records.push(entry.value);
      }
    }
    const report = coverage(c.value, records);
    return report.ok ? ok({ catalogue: c.value, records, report: report.value }) : report;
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
  options: {
    dir?: string;
    clock?: Pick<Clock, "now">;
    ids?: IdSource;
  } = {},
): Checked<Entry> {
  const dir = options.dir ?? DEFAULT_DIRECTORY;
  const r = snapshot(root, dir);
  if (!r.ok) return r;
  const target = r.value.catalogue.variants.find((v) => v.id === variant);
  if (!target || target.retired) return invalid("Expected an active variant: " + variant);
  const entry = parseEntry({
    v: 1,
    id: (options.ids ?? systemIds).next(),
    at: new Date((options.clock ?? systemClock).now()).toISOString(),
    scope: scopeOf(target),
    action,
  });
  if (!entry.ok) return entry;
  const checked = coverage(r.value.catalogue, [...r.value.records, entry.value]);
  if (!checked.ok) return checked;
  const saved = create(join(root, dir, RECORDS, recordName(entry.value)), entry.value);
  return saved.ok ? entry : saved;
}
